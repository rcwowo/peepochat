import * as React from "react"
import { toast } from "sonner"

import {
  type AppConfig,
  PEEPOCHAT_STORAGE_KEY,
  loadConfig,
  mergeRestoredConfig,
  needsOnboardingForConfig,
  parseBackupPayload,
  parseStoredConfig,
  saveConfig,
} from "@/lib/peepochat/peepochat-config"
import { restoreEmbeddedCustomSounds } from "@/lib/highlights/custom-sounds"
import {
  applyChatvoiceImport,
  fetchChannelProfiles,
  getNewChatvoiceChannels,
  type ChatvoiceImport,
} from "@/lib/chatvoice/chatvoice-import"
import { isAwaitingOnboardingFinalStep } from "@/lib/peepochat/onboarding-storage"
import { getTwitchClientId } from "@/lib/twitch/auth/oauth"
import {
  replaceTtsData,
  replaceVoiceAssignments,
  restoreSoundEffectAudioBackups,
} from "@/lib/tts/tts-db"

type IdleScheduler = (cb: () => void) => number
type IdleCanceler = (handle: number) => void

const scheduleIdle: IdleScheduler =
  typeof window !== "undefined" &&
  typeof (window as typeof window & { requestIdleCallback?: IdleScheduler })
    .requestIdleCallback === "function"
    ? (
        window as typeof window & { requestIdleCallback: IdleScheduler }
      ).requestIdleCallback.bind(window)
    : (cb) => window.setTimeout(cb, 0)

const cancelIdle: IdleCanceler =
  typeof window !== "undefined" &&
  typeof (window as typeof window & { cancelIdleCallback?: IdleCanceler })
    .cancelIdleCallback === "function"
    ? (
        window as typeof window & { cancelIdleCallback: IdleCanceler }
      ).cancelIdleCallback.bind(window)
    : (handle) => window.clearTimeout(handle)

const SAVE_FAILURE_TOAST_ID = "peepochat-config-save-failed"

function parseUpdatedAtMs(value: string | undefined): number {
  if (!value) {
    return 0
  }
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function usePeepochatConfig() {
  const [config, setConfig] = React.useState<AppConfig>(() => loadConfig())
  const [forceOnboarding, setForceOnboarding] = React.useState(false)
  const [, refreshOnboardingGate] = React.useReducer(
    (revision: number) => revision + 1,
    0
  )
  const pendingSaveRef = React.useRef<AppConfig | null>(null)
  const saveHandleRef = React.useRef<number | null>(null)
  const savedConfigRef = React.useRef(config)
  const saveFailedRef = React.useRef(false)
  const lastPersistedAtRef = React.useRef(parseUpdatedAtMs(config.updatedAt))
  const configRef = React.useRef(config)
  React.useEffect(() => {
    configRef.current = config
  }, [config])

  const needsOnboarding =
    forceOnboarding ||
    needsOnboardingForConfig(config) ||
    isAwaitingOnboardingFinalStep(config)

  const persistConfig = React.useCallback((next: AppConfig): boolean => {
    const ok = saveConfig(next)
    if (ok) {
      savedConfigRef.current = next
      if (pendingSaveRef.current === next) {
        pendingSaveRef.current = null
      }
      lastPersistedAtRef.current = Math.max(
        lastPersistedAtRef.current,
        Date.now(),
        parseUpdatedAtMs(next.updatedAt)
      )
      if (saveFailedRef.current) {
        saveFailedRef.current = false
        toast.dismiss(SAVE_FAILURE_TOAST_ID)
      }
      return true
    }

    pendingSaveRef.current = next
    if (!saveFailedRef.current) {
      saveFailedRef.current = true
      toast.error(
        "Couldn't save your settings. Browser storage may be full or blocked.",
        {
          id: SAVE_FAILURE_TOAST_ID,
          duration: 8_000,
        }
      )
    }
    return false
  }, [])

  const flushPendingSave = React.useCallback(() => {
    if (saveHandleRef.current !== null) {
      cancelIdle(saveHandleRef.current)
      saveHandleRef.current = null
    }
    const pending = pendingSaveRef.current
    if (pending) {
      persistConfig(pending)
    }
  }, [persistConfig])

  const queueSave = React.useCallback(
    (next: AppConfig) => {
      pendingSaveRef.current = next
      if (saveHandleRef.current !== null) {
        return
      }
      saveHandleRef.current = scheduleIdle(() => {
        saveHandleRef.current = null
        const pending = pendingSaveRef.current
        if (!pending) return
        persistConfig(pending)
      })
    },
    [persistConfig]
  )

  React.useEffect(() => {
    if (typeof window === "undefined") return

    const handleFlush = () => flushPendingSave()
    window.addEventListener("pagehide", handleFlush)
    window.addEventListener("beforeunload", handleFlush)
    document.addEventListener("visibilitychange", handleFlush)

    return () => {
      window.removeEventListener("pagehide", handleFlush)
      window.removeEventListener("beforeunload", handleFlush)
      document.removeEventListener("visibilitychange", handleFlush)
      flushPendingSave()
    }
  }, [flushPendingSave])

  React.useEffect(() => {
    if (typeof window === "undefined") return

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== PEEPOCHAT_STORAGE_KEY || event.newValue === null) {
        return
      }

      const incoming = parseStoredConfig(event.newValue)
      if (!incoming) {
        return
      }

      const incomingUpdatedAt = parseUpdatedAtMs(incoming.updatedAt)
      const localUpdatedAt = Math.max(
        parseUpdatedAtMs(configRef.current.updatedAt),
        lastPersistedAtRef.current
      )
      if (incomingUpdatedAt <= localUpdatedAt) {
        return
      }

      if (saveHandleRef.current !== null) {
        cancelIdle(saveHandleRef.current)
        saveHandleRef.current = null
      }
      pendingSaveRef.current = null
      savedConfigRef.current = incoming
      configRef.current = incoming
      lastPersistedAtRef.current = incomingUpdatedAt
      if (saveFailedRef.current) {
        saveFailedRef.current = false
        toast.dismiss(SAVE_FAILURE_TOAST_ID)
      }
      setConfig(incoming)
    }

    window.addEventListener("storage", handleStorage)
    return () => {
      window.removeEventListener("storage", handleStorage)
    }
  }, [])

  React.useEffect(() => {
    if (config === savedConfigRef.current) {
      return
    }
    queueSave(config)
  }, [config, queueSave])

  const updateConfig = React.useCallback(
    (updater: AppConfig | ((current: AppConfig) => AppConfig)) => {
      setConfig(updater)
    },
    []
  )

  const restoreBackup = React.useCallback(
    async (payload: string) => {
      const {
        config: restored,
        embeddedSounds,
        tts,
      } = parseBackupPayload(payload)
      if (tts.assignments && tts.soundEffects) {
        await replaceTtsData({
          assignments: tts.assignments,
          soundEffectAudio: tts.soundEffects,
        })
      } else if (tts.assignments) {
        await replaceVoiceAssignments(tts.assignments)
      } else if (tts.soundEffects) {
        await restoreSoundEffectAudioBackups(tts.soundEffects)
      }
      if (embeddedSounds.length > 0) {
        await restoreEmbeddedCustomSounds(embeddedSounds)
      }
      pendingSaveRef.current = null
      if (saveHandleRef.current !== null) {
        cancelIdle(saveHandleRef.current)
        saveHandleRef.current = null
      }

      const merged = mergeRestoredConfig(
        restored,
        configRef.current,
        getTwitchClientId()
      )
      persistConfig(merged)
      setConfig(merged)
      setForceOnboarding(needsOnboardingForConfig(merged))
      return merged
    },
    [persistConfig]
  )

  const importChatvoiceBackup = React.useCallback(
    async (imported: ChatvoiceImport) => {
      const profiles = await fetchChannelProfiles(
        getNewChatvoiceChannels(configRef.current, imported),
        configRef.current.twitch.account
      )
      pendingSaveRef.current = null
      if (saveHandleRef.current !== null) {
        cancelIdle(saveHandleRef.current)
        saveHandleRef.current = null
      }

      const previous = configRef.current
      const next = applyChatvoiceImport(previous, imported, profiles)
      persistConfig(next)
      try {
        await replaceTtsData(imported)
      } catch (error) {
        persistConfig(previous)
        throw error
      }

      configRef.current = next
      setConfig(next)
      return next
    },
    [persistConfig]
  )

  const completeOnboarding = React.useCallback(() => {
    setForceOnboarding(false)
    refreshOnboardingGate()
  }, [])

  const requireOnboarding = React.useCallback(() => {
    setForceOnboarding(true)
  }, [])

  return {
    config,
    ready: true,
    needsOnboarding,
    completeOnboarding,
    requireOnboarding,
    updateConfig,
    restoreBackup,
    importChatvoiceBackup,
  }
}
