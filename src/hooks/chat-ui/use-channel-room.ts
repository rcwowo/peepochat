import * as React from "react"

import type { TwitchChatRoomState } from "@/lib/twitch/chat/types"
import { usePeepochatChatStore } from "@/lib/peepochat/peepochat-context"
import { normalizeChannelLogin } from "@/lib/twitch/channel/channel"

export function useChannelRoom(
  login: string,
  active = true
): TwitchChatRoomState | null {
  const { subscribeToRoom, getRoom } = usePeepochatChatStore()
  const normalized = normalizeChannelLogin(login)
  const snapshotRef = React.useRef<{
    login: string
    room: TwitchChatRoomState | null
  }>({ login: "", room: null })

  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
      if (!active) {
        return () => undefined
      }

      return subscribeToRoom(normalized, onStoreChange)
    },
    [active, normalized, subscribeToRoom]
  )

  const getSnapshot = React.useCallback(() => {
    if (active || snapshotRef.current.login !== normalized) {
      const room = getRoom(normalized)
      snapshotRef.current = { login: normalized, room }
      return room
    }

    return snapshotRef.current.room
  }, [active, getRoom, normalized])

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
