import * as React from "react"

import {
  fetchChannelsByBroadcasterId,
  fetchTwitchUsersByLogin,
  type TwitchChannelInformation,
} from "@/lib/twitch/auth/api"
import { createVisibilityPoller } from "@/lib/net/visibility-poller"
import { normalizeChannelLogin } from "@/lib/twitch/channel/channel"

const CHANNEL_INFO_POLL_INTERVAL_MS = 45_000
const channelInfoCache = new Map<string, TwitchChannelInformation>()

export function clearChannelInformationCache(login?: string) {
  if (login) {
    channelInfoCache.delete(normalizeChannelLogin(login))
    return
  }
  channelInfoCache.clear()
}

export function useChannelInformation({
  login,
  broadcasterId,
  enabled,
  accessToken,
  clientId,
}: {
  login: string
  broadcasterId: string | null
  enabled: boolean
  accessToken?: string
  clientId?: string
}) {
  const channelLogin = normalizeChannelLogin(login)
  const [snapshot, setSnapshot] = React.useState<{
    login: string
    info: TwitchChannelInformation | null
  }>(() => ({
    login: channelLogin,
    info: channelInfoCache.get(channelLogin) ?? null,
  }))
  const pollingActive = Boolean(
    enabled && channelLogin && accessToken && clientId
  )
  const info =
    snapshot.login === channelLogin
      ? snapshot.info
      : (channelInfoCache.get(channelLogin) ?? null)

  React.useEffect(() => {
    if (!pollingActive) {
      return
    }

    let cancelled = false

    const load = async (signal: AbortSignal) => {
      try {
        let id = broadcasterId?.trim() ?? ""
        if (!id) {
          const [user] = await fetchTwitchUsersByLogin(
            [channelLogin],
            accessToken!,
            clientId!,
            { signal }
          )
          if (cancelled || signal.aborted) return
          id = user?.id ?? ""
        }
        if (!id) {
          return
        }

        const [channel] = await fetchChannelsByBroadcasterId(
          [id],
          accessToken!,
          clientId!,
          { signal }
        )
        if (!cancelled && !signal.aborted && channel) {
          channelInfoCache.set(channelLogin, channel)
          setSnapshot({ login: channelLogin, info: channel })
        }
      } catch {
        return
      }
    }

    const poller = createVisibilityPoller({
      intervalMs: CHANNEL_INFO_POLL_INTERVAL_MS,
      run: load,
    })
    poller.start()

    return () => {
      cancelled = true
      poller.stop()
    }
  }, [accessToken, broadcasterId, channelLogin, clientId, pollingActive])

  return pollingActive ? info : null
}
