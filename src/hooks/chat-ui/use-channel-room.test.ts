import { afterEach, describe, expect, test } from "bun:test"
import * as React from "react"
import { createRoot } from "react-dom/client"

import { useChannelRoom } from "@/hooks/chat-ui/use-channel-room"
import {
  PeepochatChatStoreContext,
  type PeepochatChatStoreContextValue,
} from "@/lib/peepochat/peepochat-context"
import { createEmptyRoom } from "@/lib/twitch/chat/timeline"
import type { TwitchChatRoomState } from "@/lib/twitch/chat/types"

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

describe("useChannelRoom", () => {
  afterEach(() => {
    document.body.innerHTML = ""
  })

  test("freezes snapshots while inactive and refreshes immediately when re-activated", () => {
    const listeners = new Map<string, Set<() => void>>()
    const rooms = new Map<string, TwitchChatRoomState>([
      ["alpha", createEmptyRoom("alpha")],
    ])

    const store: PeepochatChatStoreContextValue = {
      subscribeToRoom(login, listener) {
        let set = listeners.get(login)
        if (!set) {
          set = new Set()
          listeners.set(login, set)
        }
        set.add(listener)
        return () => {
          set?.delete(listener)
        }
      },
      getRoom(login) {
        return rooms.get(login) ?? null
      },
      subscribeToChatters: () => () => undefined,
      getChatters: () => [],
      getChatterByLogin: () => null,
      getBadgeCatalogByRoomId: () => new Map(),
      subscribeToBadgeCatalogs: () => () => undefined,
      loadBadgesForRoom: () => undefined,
      ensureSharedChatSourceProfiles: () => undefined,
      markChatMessageDeleted: () => undefined,
      subscribeToNickname: () => () => undefined,
      getNickname: () => null,
    }

    const pushRoom = (login: string, next: TwitchChatRoomState) => {
      rooms.set(login, next)
      for (const listener of listeners.get(login) ?? []) {
        listener()
      }
    }

    let renders = 0
    const observed = { room: null as TwitchChatRoomState | null }

    function Probe({ active }: { active: boolean }) {
      renders += 1
      observed.room = useChannelRoom("alpha", active)
      return null
    }

    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)

    const renderWith = (active: boolean) => {
      React.act(() => {
        root.render(
          React.createElement(
            PeepochatChatStoreContext.Provider,
            { value: store },
            React.createElement(Probe, { active })
          )
        )
      })
    }

    try {
      renderWith(true)
      expect(renders).toBe(1)
      expect(observed.room?.joined).toBe(false)
      expect(listeners.get("alpha")?.size).toBe(1)

      const joinedRoom: TwitchChatRoomState = {
        ...createEmptyRoom("alpha"),
        joined: true,
        roomId: "1",
      }
      React.act(() => {
        pushRoom("alpha", joinedRoom)
      })
      expect(renders).toBe(2)
      expect(observed.room).toBe(joinedRoom)

      renderWith(false)
      expect(listeners.get("alpha")?.size).toBe(0)
      const rendersWhileInactiveStart = renders

      const backgroundUpdate: TwitchChatRoomState = {
        ...joinedRoom,
        roomId: "2",
      }
      React.act(() => {
        pushRoom("alpha", backgroundUpdate)
      })
      expect(renders).toBe(rendersWhileInactiveStart)
      expect(observed.room).toBe(joinedRoom)

      renderWith(true)
      expect(listeners.get("alpha")?.size).toBe(1)
      expect(observed.room).toBe(backgroundUpdate)
    } finally {
      React.act(() => {
        root.unmount()
      })
      container.remove()
    }
  })
})
