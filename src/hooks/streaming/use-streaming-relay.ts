import * as React from "react"

import { resolveMessageBadges } from "@/lib/chat/presentation/badges"
import { getSharedChatSourceProfile } from "@/lib/chat/shared-chat/profiles"
import {
  usePeepochatChat,
  usePeepochatSettings,
} from "@/lib/peepochat/peepochat-context"
import { resolveChatOverlayChannel } from "@/lib/streaming/streaming-config"
import { useStreaming } from "@/lib/streaming/streaming-context"

export function useStreamingRelay() {
  const { host } = useStreaming()
  const { config, needsOnboarding } = usePeepochatSettings()
  const {
    subscribeToChatMessages,
    subscribeToChatModeration,
    subscribeToRoom,
    getRoomId,
    getBadgeCatalogByRoomId,
    loadBadgesForRoom,
    ensureSharedChatSourceProfiles,
    getMemberBadge,
    hideBlockedUsers,
    isUserBlocked,
  } = usePeepochatChat()
  const { obs, chatOverlay } = config.streaming
  const { enabled: obsEnabled, host: obsHost, port, password } = obs
  const enabled = obsEnabled && !needsOnboarding
  const channelLogin = resolveChatOverlayChannel(
    chatOverlay,
    config.twitch.account?.login
  )

  React.useEffect(() => {
    host.relay.setChannel(channelLogin)
  }, [channelLogin, host])

  React.useEffect(() => {
    host.relay.setConfig(chatOverlay)
  }, [chatOverlay, host])

  React.useEffect(() => {
    if (enabled) {
      host.start({ host: obsHost, port, password })
    } else {
      host.stop()
    }
  }, [enabled, host, obsHost, password, port])

  React.useEffect(() => () => host.stop(), [host])

  React.useEffect(() => {
    if (!enabled || !channelLogin) {
      return
    }
    const loadBadges = () => loadBadgesForRoom(getRoomId(channelLogin))
    loadBadges()
    return subscribeToRoom(channelLogin, loadBadges)
  }, [channelLogin, enabled, getRoomId, loadBadgesForRoom, subscribeToRoom])

  React.useEffect(() => {
    if (!enabled) {
      return
    }
    return subscribeToChatMessages((message) => {
      if (!host.relay.acceptsChannel(message.channel)) {
        return
      }

      const { sourceRoomId } = message
      if (sourceRoomId) {
        loadBadgesForRoom(sourceRoomId)
        ensureSharedChatSourceProfiles([sourceRoomId])
      }
      const source = sourceRoomId
        ? getSharedChatSourceProfile(sourceRoomId)
        : null

      host.relay.handleChatMessage(message, {
        badges: resolveMessageBadges(
          message.badges,
          getBadgeCatalogByRoomId(sourceRoomId ?? message.roomId)
        ),
        memberBadge: getMemberBadge(message.userId),
        sourceChannel: source
          ? {
              login: source.login,
              displayName: source.displayName,
              profileImageUrl: source.profileImageUrl,
            }
          : null,
      })
    })
  }, [
    enabled,
    ensureSharedChatSourceProfiles,
    getBadgeCatalogByRoomId,
    getMemberBadge,
    host,
    loadBadgesForRoom,
    subscribeToChatMessages,
  ])

  React.useEffect(() => {
    if (!enabled) {
      return
    }
    return subscribeToChatModeration((event) =>
      host.relay.handleModeration(event)
    )
  }, [enabled, host, subscribeToChatModeration])

  React.useEffect(() => {
    if (hideBlockedUsers) {
      host.relay.removeUsers(isUserBlocked)
    }
  }, [hideBlockedUsers, host, isUserBlocked])
}
