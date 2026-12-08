import * as React from "react"

import type { TwitchAccount } from "@/lib/peepochat/peepochat-config"
import {
  fetchChannelsByBroadcasterId,
  fetchLiveStreamsByLogin,
  fetchTwitchUsersByLogin,
  type TwitchChannelInformation,
  type TwitchLiveStream,
  type TwitchUser,
} from "@/lib/twitch/auth/api"
import { createVisibilityPoller } from "@/lib/net/visibility-poller"

const PLAYER_STREAM_POLL_INTERVAL_MS = 45_000

type PlayerChannelData = {
  user: TwitchUser | null
  channel: TwitchChannelInformation | null
  stream: TwitchLiveStream | null
  loading: boolean
  error: boolean
}

const EMPTY_PLAYER_CHANNEL_DATA: PlayerChannelData = {
  user: null,
  channel: null,
  stream: null,
  loading: false,
  error: false,
}

class PlayerChannelDataEntry {
  private snapshot: PlayerChannelData = {
    ...EMPTY_PLAYER_CHANNEL_DATA,
    loading: true,
  }
  private readonly listeners = new Set<() => void>()
  private poller: ReturnType<typeof createVisibilityPoller> | null = null
  private profileAbort: AbortController | null = null
  private generation = 0
  private profileError = false
  private streamError = false
  private readonly channelLogin: string
  private account: TwitchAccount

  constructor(channelLogin: string, account: TwitchAccount) {
    this.channelLogin = channelLogin
    this.account = account
  }

  getSnapshot = () => this.snapshot

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      this.start()
    }

    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        this.stop()
      }
    }
  }

  private publish(next: Partial<PlayerChannelData>) {
    this.snapshot = {
      ...this.snapshot,
      ...next,
      error: this.profileError || this.streamError,
    }
    this.listeners.forEach((listener) => listener())
  }

  private start() {
    const generation = ++this.generation
    this.publish({ loading: true })
    this.profileAbort?.abort()
    const profileController = new AbortController()
    this.profileAbort = profileController
    void this.loadProfile(generation, profileController.signal)

    this.poller?.stop()
    this.poller = createVisibilityPoller({
      intervalMs: PLAYER_STREAM_POLL_INTERVAL_MS,
      run: (signal) => this.loadStream(generation, signal),
    })
    this.poller.start()
  }

  private stop() {
    this.generation += 1
    this.profileAbort?.abort()
    this.profileAbort = null
    this.poller?.stop()
    this.poller = null
  }

  get listenerCount() {
    return this.listeners.size
  }

  updateAccount(account: TwitchAccount) {
    this.account = account
  }

  private async loadProfile(generation: number, signal: AbortSignal) {
    try {
      const [user] = await fetchTwitchUsersByLogin(
        [this.channelLogin],
        this.account.accessToken,
        this.account.clientId,
        { signal }
      )
      if (generation !== this.generation || signal.aborted) {
        return
      }

      if (!user) {
        this.profileError = true
        this.publish({ user: null, channel: null, loading: false })
        return
      }

      const [channel] = await fetchChannelsByBroadcasterId(
        [user.id],
        this.account.accessToken,
        this.account.clientId,
        { signal }
      )
      if (generation !== this.generation || signal.aborted) {
        return
      }

      this.profileError = false
      this.publish({ user, channel: channel ?? null, loading: false })
    } catch {
      if (generation === this.generation && !signal.aborted) {
        this.profileError = true
        this.publish({ loading: false })
      }
    }
  }

  private async loadStream(generation: number, signal: AbortSignal) {
    try {
      const [stream] = await fetchLiveStreamsByLogin(
        [this.channelLogin],
        this.account.accessToken,
        this.account.clientId,
        { signal }
      )
      if (generation === this.generation && !signal.aborted) {
        this.streamError = false
        this.publish({ stream: stream ?? null })
      }
    } catch {
      if (generation === this.generation && !signal.aborted) {
        this.streamError = true
        this.publish({})
      }
    }
  }
}

const playerChannelDataEntries = new Map<string, PlayerChannelDataEntry>()

export function usePlayerChannelData(
  channelLogin: string,
  account: TwitchAccount | null
) {
  const binding = React.useMemo(() => {
    if (!account) {
      return null
    }

    const key = [account.id, account.clientId, channelLogin].join(":")
    const existing = playerChannelDataEntries.get(key)
    if (existing) {
      return { key, entry: existing }
    }

    const created = new PlayerChannelDataEntry(channelLogin, account)
    playerChannelDataEntries.set(key, created)
    return { key, entry: created }
  }, [account, channelLogin])
  const entry = binding?.entry ?? null
  const bindingKey = binding?.key ?? null

  React.useLayoutEffect(() => {
    if (entry && account) {
      entry.updateAccount(account)
    }
  }, [account, entry])

  const subscribe = React.useCallback(
    (listener: () => void) => {
      if (!entry || bindingKey === null) {
        return () => undefined
      }
      playerChannelDataEntries.set(bindingKey, entry)
      const unsubscribe = entry.subscribe(listener)
      return () => {
        unsubscribe()
        if (entry.listenerCount === 0) {
          if (playerChannelDataEntries.get(bindingKey) === entry) {
            playerChannelDataEntries.delete(bindingKey)
          }
        }
      }
    },
    [entry, bindingKey]
  )
  const getSnapshot = React.useCallback(
    () => entry?.getSnapshot() ?? EMPTY_PLAYER_CHANNEL_DATA,
    [entry]
  )

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
