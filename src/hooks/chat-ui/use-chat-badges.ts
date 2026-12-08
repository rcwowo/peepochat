import * as React from "react"

import { useLazyRef } from "@/hooks/use-lazy-ref"
import {
  createEmptyBadgeCatalog,
  loadChannelBadgeCatalog,
  loadGlobalBadgeCatalog,
  mergeBadgeCatalogs,
  type ChatBadgeCatalog,
} from "@/lib/chat/presentation/badges"
import type { TwitchAccount } from "@/lib/peepochat/peepochat-config"

const EMPTY_BADGE_CATALOG = createEmptyBadgeCatalog()

export const BADGE_RETRY_BASE_MS = 15_000
export const BADGE_RETRY_MAX_MS = 5 * 60_000
export const BADGE_MAX_AUTO_RETRIES = 5

export function computeBadgeRetryDelayMs(attempt: number): number {
  return Math.min(
    BADGE_RETRY_MAX_MS,
    BADGE_RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1)
  )
}

type FailureState = {
  failedAt: number
  attempts: number
}

export function useChatBadges(account: TwitchAccount | null) {
  const globalCatalogRef = React.useRef<ChatBadgeCatalog>(EMPTY_BADGE_CATALOG)
  const channelCatalogsRef = useLazyRef(
    () => ({}) as Record<string, ChatBadgeCatalog>
  )
  const listenersRef = useLazyRef(() => new Set<() => void>())
  const globalLoadingRef = React.useRef(false)
  const globalRetryTimeoutRef = React.useRef<number | null>(null)
  const channelLoadingRef = useLazyRef(() => new Set<string>())
  const loadedRoomIdsRef = useLazyRef(() => new Set<string>())
  const channelFailuresRef = useLazyRef(() => new Map<string, FailureState>())
  const channelRetryTimeoutsRef = useLazyRef(() => new Map<string, number>())
  const accountRef = React.useRef(account)
  const generationRef = React.useRef(0)

  React.useLayoutEffect(() => {
    accountRef.current = account
  }, [account])

  const notifyBadgeCatalogs = React.useCallback(() => {
    for (const listener of listenersRef.current) {
      listener()
    }
  }, [listenersRef])

  const clearChannelRetry = React.useCallback(
    (roomId: string) => {
      const timeoutId = channelRetryTimeoutsRef.current.get(roomId)
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId)
        channelRetryTimeoutsRef.current.delete(roomId)
      }
    },
    [channelRetryTimeoutsRef]
  )

  const clearAllRetries = React.useCallback(() => {
    if (globalRetryTimeoutRef.current !== null) {
      window.clearTimeout(globalRetryTimeoutRef.current)
      globalRetryTimeoutRef.current = null
    }
    for (const timeoutId of channelRetryTimeoutsRef.current.values()) {
      window.clearTimeout(timeoutId)
    }
    channelRetryTimeoutsRef.current.clear()
  }, [channelRetryTimeoutsRef])

  React.useEffect(() => {
    return () => {
      generationRef.current += 1
      clearAllRetries()
    }
  }, [clearAllRetries])

  const accessToken = account?.accessToken ?? null
  const clientId = account?.clientId ?? null

  React.useEffect(() => {
    generationRef.current += 1
    const generation = generationRef.current
    clearAllRetries()
    channelFailuresRef.current.clear()

    if (!accessToken || !clientId) {
      globalCatalogRef.current = EMPTY_BADGE_CATALOG
      loadedRoomIdsRef.current.clear()
      for (const roomId of Object.keys(channelCatalogsRef.current)) {
        delete channelCatalogsRef.current[roomId]
      }
      notifyBadgeCatalogs()
      return
    }

    let cancelled = false

    const attemptGlobalLoad = (attempt: number) => {
      if (cancelled || generation !== generationRef.current) {
        return
      }
      if (globalLoadingRef.current) {
        return
      }

      globalLoadingRef.current = true

      void loadGlobalBadgeCatalog(accessToken, clientId)
        .then((nextCatalog) => {
          if (cancelled || generation !== generationRef.current) {
            return
          }
          globalCatalogRef.current = nextCatalog
          notifyBadgeCatalogs()
        })
        .catch(() => {
          if (cancelled || generation !== generationRef.current) {
            return
          }
          if (attempt < BADGE_MAX_AUTO_RETRIES) {
            const delayMs = computeBadgeRetryDelayMs(attempt + 1)
            globalRetryTimeoutRef.current = window.setTimeout(() => {
              globalRetryTimeoutRef.current = null
              attemptGlobalLoad(attempt + 1)
            }, delayMs)
          }
        })
        .finally(() => {
          globalLoadingRef.current = false
        })
    }

    attemptGlobalLoad(0)

    return () => {
      cancelled = true
      if (globalRetryTimeoutRef.current !== null) {
        window.clearTimeout(globalRetryTimeoutRef.current)
        globalRetryTimeoutRef.current = null
      }
    }
  }, [
    accessToken,
    channelCatalogsRef,
    channelFailuresRef,
    clearAllRetries,
    clientId,
    loadedRoomIdsRef,
    notifyBadgeCatalogs,
  ])

  const loadBadgesForRoomRef = React.useRef<(roomId: string | null) => void>(
    () => {}
  )

  const loadBadgesForRoom = React.useCallback(
    (roomId: string | null) => {
      const currentAccount = accountRef.current
      if (!roomId || !currentAccount) {
        return
      }

      if (
        loadedRoomIdsRef.current.has(roomId) ||
        channelLoadingRef.current.has(roomId)
      ) {
        return
      }

      const failure = channelFailuresRef.current.get(roomId)
      if (failure) {
        const cooldownMs = computeBadgeRetryDelayMs(failure.attempts)
        if (Date.now() - failure.failedAt < cooldownMs) {
          return
        }
      }

      clearChannelRetry(roomId)
      channelLoadingRef.current.add(roomId)
      const generation = generationRef.current

      void loadChannelBadgeCatalog(
        roomId,
        currentAccount.accessToken,
        currentAccount.clientId
      )
        .then((nextCatalog) => {
          if (generation !== generationRef.current) {
            return
          }
          channelFailuresRef.current.delete(roomId)
          loadedRoomIdsRef.current.add(roomId)
          channelCatalogsRef.current[roomId] = nextCatalog
          notifyBadgeCatalogs()
        })
        .catch(() => {
          if (generation !== generationRef.current) {
            return
          }
          const nextAttempts =
            (channelFailuresRef.current.get(roomId)?.attempts ?? 0) + 1
          channelFailuresRef.current.set(roomId, {
            failedAt: Date.now(),
            attempts: nextAttempts,
          })

          if (nextAttempts <= BADGE_MAX_AUTO_RETRIES) {
            const delayMs = computeBadgeRetryDelayMs(nextAttempts)
            const timeoutId = window.setTimeout(() => {
              channelRetryTimeoutsRef.current.delete(roomId)
              if (generation !== generationRef.current) {
                return
              }
              loadBadgesForRoomRef.current(roomId)
            }, delayMs)
            channelRetryTimeoutsRef.current.set(roomId, timeoutId)
          }
        })
        .finally(() => {
          channelLoadingRef.current.delete(roomId)
        })
    },
    [
      channelCatalogsRef,
      channelFailuresRef,
      channelLoadingRef,
      channelRetryTimeoutsRef,
      clearChannelRetry,
      loadedRoomIdsRef,
      notifyBadgeCatalogs,
    ]
  )

  React.useLayoutEffect(() => {
    loadBadgesForRoomRef.current = loadBadgesForRoom
  }, [loadBadgesForRoom])

  type MergedEntry = {
    global: ChatBadgeCatalog
    channel: ChatBadgeCatalog
    merged: ChatBadgeCatalog
  }
  const mergedCatalogsRef = useLazyRef(() => new Map<string, MergedEntry>())

  const getBadgeCatalog = React.useCallback(
    (roomId: string | null): ChatBadgeCatalog => {
      if (!accountRef.current) {
        return EMPTY_BADGE_CATALOG
      }

      const globalCatalog = globalCatalogRef.current
      if (!roomId) {
        return globalCatalog
      }

      const channelCatalog = channelCatalogsRef.current[roomId]
      if (!channelCatalog) {
        return globalCatalog
      }

      const cache = mergedCatalogsRef.current
      const cached = cache.get(roomId)
      if (
        cached &&
        cached.global === globalCatalog &&
        cached.channel === channelCatalog
      ) {
        return cached.merged
      }

      const merged = mergeBadgeCatalogs(globalCatalog, channelCatalog)
      cache.set(roomId, {
        global: globalCatalog,
        channel: channelCatalog,
        merged,
      })
      return merged
    },
    [channelCatalogsRef, mergedCatalogsRef]
  )

  const subscribeToBadgeCatalogs = React.useCallback(
    (onStoreChange: () => void) => {
      listenersRef.current.add(onStoreChange)
      return () => {
        listenersRef.current.delete(onStoreChange)
      }
    },
    [listenersRef]
  )

  return {
    getBadgeCatalog,
    loadBadgesForRoom,
    subscribeToBadgeCatalogs,
    hasBadgeSupport: Boolean(account),
  }
}
