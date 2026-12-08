import * as React from "react"
import { toast } from "sonner"

import type {
  PendingConnect,
  PendingConnectionRecovery,
  PendingReadConnect,
} from "@/hooks/twitch/chat/types"
import { RECONNECT_TOAST_ID } from "@/hooks/twitch/chat/types"
import type { ChatEmotesApi } from "@/hooks/twitch/chat/use-chat-emotes"
import type { ChatSendApi } from "@/hooks/twitch/chat/use-chat-send"
import type { RecentMessagesApi } from "@/hooks/twitch/chat/use-recent-messages"
import type { RoomStore } from "@/hooks/twitch/chat/use-room-store"
import type { TimelineApi } from "@/hooks/twitch/chat/use-timeline"
import { useLazyRef } from "@/hooks/use-lazy-ref"
import { useRetainedRef } from "@/hooks/use-retained-ref"
import {
  formatChatModesNotice,
  hasAnyChatModeEnabled,
  mergeChatModes,
} from "@/lib/chat/room/modes"
import { retainDevRuntime } from "@/lib/dev/retain-runtime"
import { clearChannelInformationCache } from "@/hooks/twitch/player/use-channel-information"
import { clearChannelMessageHighlights } from "@/lib/highlights/channel-message-highlights"
import { clearIvrCache } from "@/lib/ivr/ivr-api"
import { clearBroadcasterProfileForRoom } from "@/lib/twitch/channel/broadcaster-profiles"
import { devChatLogger } from "@/lib/dev-logger"
import {
  buildSyncChannelsKey,
  createEmptySenderState,
  selfChatStatesEqual,
  toSelfChatState,
  type SenderState,
} from "@/lib/twitch/chat/timeline"
import { normalizeChannelLogin } from "@/lib/twitch/channel/channel"
import {
  createChannelConnectFailureSystemMessage,
  createChatModesSystemMessage,
  TwitchChatClient,
  type TwitchChatConnectOptions,
  type TwitchChatEvent,
  type TwitchChatMessage,
  type TwitchClearChatEvent,
  type TwitchClearMsgEvent,
  type TwitchConnectionState,
  type TwitchSystemMessage,
} from "@/lib/twitch/chat/chat"
import type { TwitchSelfChatState } from "@/lib/twitch/chat/types"

type ClientSlot = {
  client: TwitchChatClient | null
}

function getReadClientSlot(): ClientSlot {
  return retainDevRuntime("twitch-read-client", () => ({
    client: null as TwitchChatClient | null,
  }))
}

function getSendClientSlot(): ClientSlot {
  return retainDevRuntime("twitch-send-client", () => ({
    client: null as TwitchChatClient | null,
  }))
}

function releaseReadClient(
  readClientRef: React.MutableRefObject<TwitchChatClient | null>
) {
  readClientRef.current?.close()
  readClientRef.current = null
  getReadClientSlot().client = null
}

function releaseSendClient(
  sendClientRef: React.MutableRefObject<TwitchChatClient | null>
) {
  sendClientRef.current?.close()
  sendClientRef.current = null
  getSendClientSlot().client = null
}

export type ReadClientHandlers = {
  onMessage: (message: TwitchChatMessage) => void
  onClearMsg: (event: TwitchClearMsgEvent) => void
  onClearChat: (event: TwitchClearChatEvent) => void
  onSystem: (message: TwitchSystemMessage) => void
  loadRecentMessages: (login: string) => void
  ensureRoomEmotes: (login: string, roomId: string | null) => void
  isRoomEmotesSettled: (roomId: string) => boolean
  onRoomReady?: (login: string, roomId: string) => void
}

export type SendClientHandlers = {
  onSystemNotice: (message: TwitchSystemMessage) => void
  onSelfStateChannel: (login: string) => void
  probeSendRestrictions: () => void
}

type UseChatConnectionOptions = {
  roomStore: RoomStore
  timeline: TimelineApi
  emotes: Pick<ChatEmotesApi, "clearEmotesForRoomIds" | "clearAllEmoteState">
  recentMessages: Pick<
    RecentMessagesApi,
    "clearHistoryForLogins" | "clearAllHistoryState" | "markReadDisconnected"
  >
  send: Pick<ChatSendApi, "clearAllSendBlocks" | "resetRateLimiter">
  readHandlersRef: React.MutableRefObject<ReadClientHandlers>
  sendHandlersRef: React.MutableRefObject<SendClientHandlers>
  syncedChannelsRef: React.MutableRefObject<string[]>
  sendClientRef: React.MutableRefObject<TwitchChatClient | null>
  selfStatesRef: React.MutableRefObject<Map<string, TwitchSelfChatState>>
  appendLog: (text: string) => void
  onSelfStateChangedRef?: React.RefObject<
    ((state: TwitchSelfChatState) => void) | null
  >
  onAuthFailure?: (reason: "expired" | "scopes") => void
  onRoomsRemoved?: (logins: string[]) => void
  onAllRoomsCleared?: () => void
}

export function useChatConnection({
  roomStore,
  timeline,
  emotes,
  recentMessages,
  send,
  readHandlersRef,
  sendHandlersRef,
  syncedChannelsRef,
  sendClientRef,
  selfStatesRef,
  appendLog,
  onSelfStateChangedRef,
  onAuthFailure,
  onRoomsRemoved,
  onAllRoomsCleared,
}: UseChatConnectionOptions) {
  const {
    commitRooms,
    updateExistingRoom,
    ensureRooms,
    removeRooms,
    clearAllRooms,
    roomsRef,
  } = roomStore
  const { flushPendingForLogins, flushAllPending } = timeline
  const { clearEmotesForRoomIds, clearAllEmoteState } = emotes
  const { clearHistoryForLogins, clearAllHistoryState, markReadDisconnected } =
    recentMessages
  const { clearAllSendBlocks, resetRateLimiter } = send

  const readClientRef = React.useRef<TwitchChatClient | null>(
    getReadClientSlot().client
  )
  const pendingConnectRef = React.useRef<PendingReadConnect | null>(null)
  const pendingSendConnectRef = React.useRef<PendingConnect | null>(null)
  const sendConnectKeyRef = useRetainedRef("send-connect-key", () => "")
  const readJoinedChannelsRef = useRetainedRef(
    "read-joined-channels",
    () => new Set<string>()
  )
  const readFailedChannelsRef = useRetainedRef(
    "read-failed-channels",
    () => new Set<string>()
  )
  const connectionRecoveryRef = React.useRef<PendingConnectionRecovery | null>(
    null
  )
  const connectionRecoveryIdRef = React.useRef(0)
  const wasFullySyncedRef = useRetainedRef("was-fully-synced", () => false)
  const pendingSyncPromiseRef = React.useRef<{
    key: string
    promise: Promise<void>
  } | null>(null)
  const hasAnnouncedConnectedRef = useRetainedRef(
    "has-announced-connected",
    () => false
  )
  const pendingChatModesNoticeRef = useLazyRef(() => new Set<string>())
  const onRoomsRemovedRef = React.useRef(onRoomsRemoved)
  const onAllRoomsClearedRef = React.useRef(onAllRoomsCleared)
  const onAuthFailureRef = React.useRef(onAuthFailure)
  React.useLayoutEffect(() => {
    onRoomsRemovedRef.current = onRoomsRemoved
    onAllRoomsClearedRef.current = onAllRoomsCleared
    onAuthFailureRef.current = onAuthFailure
  }, [onAllRoomsCleared, onAuthFailure, onRoomsRemoved])

  const senderStateRef = useLazyRef<SenderState>(createEmptySenderState)
  const [selfStates, setSelfStates] = React.useState<
    Record<string, TwitchSelfChatState>
  >(() => Object.fromEntries(selfStatesRef.current))

  const [connectionState, setConnectionState] =
    React.useState<TwitchConnectionState>(() => ({
      connected: Boolean(getReadClientSlot().client?.isConnected),
      connecting: false,
      lastError: null,
    }))
  const [sendConnectionState, setSendConnectionState] =
    React.useState<TwitchConnectionState>(() => ({
      connected: Boolean(getSendClientSlot().client?.isConnected),
      connecting: false,
      lastError: null,
    }))

  const updateSelfState = React.useCallback(
    (nextState: TwitchSelfChatState) => {
      const previous = selfStatesRef.current.get(nextState.channel)
      const state =
        previous && selfChatStatesEqual(previous, nextState)
          ? previous
          : nextState
      if (state !== previous) {
        selfStatesRef.current.set(state.channel, state)
        setSelfStates((current) => ({
          ...current,
          [state.channel]: state,
        }))
      }
      senderStateRef.current = {
        color: state.color,
        badges: state.badges,
        displayName: state.displayName || null,
        isBroadcaster: state.isBroadcaster,
        isModerator: state.isModerator,
        isSubscriber: state.isSubscriber,
        isVip: state.isVip,
      }
      onSelfStateChangedRef?.current?.(state)
    },
    [onSelfStateChangedRef, selfStatesRef, senderStateRef]
  )

  const getSelfChatState = React.useCallback(
    (login: string): TwitchSelfChatState | null => {
      const normalized = normalizeChannelLogin(login)
      return selfStates[normalized] ?? null
    },
    [selfStates]
  )

  const isReadConnectionSynced = React.useCallback(() => {
    const expected = syncedChannelsRef.current
    return (
      expected.length > 0 &&
      Boolean(readClientRef.current?.isConnected) &&
      expected.every(
        (login) =>
          readJoinedChannelsRef.current.has(login) ||
          readFailedChannelsRef.current.has(login)
      )
    )
  }, [
    readClientRef,
    readFailedChannelsRef,
    readJoinedChannelsRef,
    syncedChannelsRef,
  ])

  const isConnectionFullySynced = React.useCallback(() => {
    const sendConnectionExpected = sendConnectKeyRef.current.length > 0
    return (
      isReadConnectionSynced() &&
      (!sendConnectionExpected || Boolean(sendClientRef.current?.isConnected))
    )
  }, [isReadConnectionSynced, sendClientRef, sendConnectKeyRef])

  const finishConnectionRecovery = React.useCallback(() => {
    const recovery = connectionRecoveryRef.current
    if (!recovery) {
      return
    }

    connectionRecoveryRef.current = null
    recovery.resolve()
    toast.success("Reconnected.", {
      id: RECONNECT_TOAST_ID,
      duration: 4_000,
    })
  }, [])

  const markConnectionSyncedIfReady = React.useCallback(() => {
    if (!isConnectionFullySynced()) {
      return
    }

    wasFullySyncedRef.current = true
    finishConnectionRecovery()
  }, [finishConnectionRecovery, isConnectionFullySynced, wasFullySyncedRef])

  const beginConnectionRecovery = React.useCallback(() => {
    if (
      !wasFullySyncedRef.current ||
      syncedChannelsRef.current.length === 0 ||
      connectionRecoveryRef.current
    ) {
      return
    }

    let resolveRecovery!: () => void
    const promise = new Promise<void>((resolve) => {
      resolveRecovery = resolve
    })
    const recovery = {
      id: connectionRecoveryIdRef.current + 1,
      promise,
      resolve: resolveRecovery,
    }

    connectionRecoveryIdRef.current = recovery.id
    connectionRecoveryRef.current = recovery

    toast.loading(
      "It looks like you've lost connection. Trying to reconnect...",
      {
        id: RECONNECT_TOAST_ID,
        duration: Infinity,
      }
    )
  }, [syncedChannelsRef, wasFullySyncedRef])

  const handleReadConnectionLost = React.useCallback(
    (reason: string) => {
      beginConnectionRecovery()
      setConnectionState((prev) => ({
        ...prev,
        connected: false,
        connecting: true,
        lastError: reason,
      }))
    },
    [beginConnectionRecovery]
  )

  const handleSendConnectionLost = React.useCallback(
    (reason: string) => {
      beginConnectionRecovery()
      setSendConnectionState((prev) => ({
        ...prev,
        connected: false,
        connecting: true,
        lastError: reason,
      }))
    },
    [beginConnectionRecovery]
  )

  const completePendingReadSyncIfReady = React.useCallback(() => {
    const pending = pendingConnectRef.current
    if (!pending || !readClientRef.current?.isConnected) {
      return
    }
    if (
      pending.expectedChannels.some(
        (login) =>
          !readJoinedChannelsRef.current.has(login) &&
          !readFailedChannelsRef.current.has(login)
      )
    ) {
      return
    }

    pendingConnectRef.current = null
    pending.resolve()
  }, [
    pendingConnectRef,
    readClientRef,
    readFailedChannelsRef,
    readJoinedChannelsRef,
  ])

  const resolveConnectionRecovery = React.useCallback(() => {
    const recovery = connectionRecoveryRef.current
    if (!recovery) {
      return
    }

    connectionRecoveryRef.current = null
    recovery.resolve()
    toast.dismiss(RECONNECT_TOAST_ID)
  }, [])

  React.useEffect(() => {
    if (typeof window === "undefined") {
      return
    }

    const handleOffline = () => {
      readClientRef.current?.forceReconnect("Browser went offline")
      sendClientRef.current?.forceReconnect("Browser went offline")
    }

    const handleResume = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return
      }
      readClientRef.current?.reconnectIfNeeded()
      sendClientRef.current?.reconnectIfNeeded()
    }

    window.addEventListener("offline", handleOffline)
    window.addEventListener("online", handleResume)
    document.addEventListener("visibilitychange", handleResume)
    return () => {
      window.removeEventListener("offline", handleOffline)
      window.removeEventListener("online", handleResume)
      document.removeEventListener("visibilitychange", handleResume)
    }
  }, [sendClientRef])

  const getReadClient = React.useCallback(() => {
    const handleEvent = (event: TwitchChatEvent) => {
      const handlers = readHandlersRef.current
      switch (event.type) {
        case "connection-lost":
          if (readJoinedChannelsRef.current.size > 0) {
            markReadDisconnected([...readJoinedChannelsRef.current])
          }
          handleReadConnectionLost(event.reason)
          break
        case "connected":
          setConnectionState((prev) => ({
            ...prev,
            connected: true,
            connecting: false,
            lastError: null,
          }))
          if (!hasAnnouncedConnectedRef.current) {
            hasAnnouncedConnectedRef.current = true
          }
          completePendingReadSyncIfReady()
          markConnectionSyncedIfReady()
          break
        case "disconnected":
          if (event.reason !== null) {
            markReadDisconnected([
              ...new Set([
                ...readJoinedChannelsRef.current,
                ...syncedChannelsRef.current,
              ]),
            ])
          }
          readJoinedChannelsRef.current.clear()
          readFailedChannelsRef.current.clear()
          setConnectionState((prev) => ({
            ...prev,
            connected: false,
            connecting: connectionRecoveryRef.current ? true : false,
            lastError: event.reason,
          }))
          commitRooms((current) => {
            const next = { ...current }
            const syncedChannels = new Set(syncedChannelsRef.current)
            for (const login of Object.keys(next)) {
              next[login] = {
                ...next[login],
                joined: false,
                joining: syncedChannels.has(login),
              }
            }
            return next
          })
          pendingConnectRef.current?.reject(
            new Error(event.reason ?? "Disconnected")
          )
          pendingConnectRef.current = null
          break
        case "channel-joined": {
          const login = normalizeChannelLogin(event.channel)
          if (!syncedChannelsRef.current.includes(login)) {
            break
          }
          readFailedChannelsRef.current.delete(login)
          readJoinedChannelsRef.current.add(login)
          updateExistingRoom(login, (room) => ({
            ...room,
            joined: true,
            joining: false,
          }))
          handlers.loadRecentMessages(login)
          completePendingReadSyncIfReady()
          markConnectionSyncedIfReady()
          break
        }
        case "channel-parted": {
          const login = normalizeChannelLogin(event.channel)
          readJoinedChannelsRef.current.delete(login)
          updateExistingRoom(login, (room) => ({
            ...room,
            joined: false,
            joining: false,
          }))
          break
        }
        case "channel-join-failed": {
          const login = normalizeChannelLogin(event.channel)
          if (
            !syncedChannelsRef.current.includes(login) ||
            readJoinedChannelsRef.current.has(login)
          ) {
            break
          }
          readFailedChannelsRef.current.add(login)
          updateExistingRoom(login, (room) => ({
            ...room,
            joined: false,
            joining: false,
          }))
          handlers.onSystem(createChannelConnectFailureSystemMessage(login))
          completePendingReadSyncIfReady()
          markConnectionSyncedIfReady()
          break
        }
        case "room-state": {
          const login = normalizeChannelLogin(event.state.channel)
          if (!syncedChannelsRef.current.includes(login)) {
            break
          }
          const previousRoom = roomsRef.current[login]
          const nextModes = mergeChatModes(
            previousRoom?.chatModes,
            event.state.modes
          )
          readFailedChannelsRef.current.delete(login)
          readJoinedChannelsRef.current.add(login)
          updateExistingRoom(login, (room) => ({
            ...room,
            roomId: event.state.roomId ?? room.roomId,
            chatModes: mergeChatModes(room.chatModes, event.state.modes),
            joined: true,
            joining: false,
          }))
          if (pendingChatModesNoticeRef.current.has(login)) {
            const roomId = event.state.roomId ?? roomsRef.current[login]?.roomId
            if (hasAnyChatModeEnabled(nextModes)) {
              const message = formatChatModesNotice(nextModes)
              if (message) {
                handlers.onSystem(
                  createChatModesSystemMessage({
                    channel: login,
                    roomId: roomId ?? null,
                    text: message,
                  })
                )
                pendingChatModesNoticeRef.current.delete(login)
                if (roomId) {
                  handlers.onRoomReady?.(login, roomId)
                }
              }
            } else if (event.state.isComplete) {
              pendingChatModesNoticeRef.current.delete(login)
              if (roomId) {
                handlers.onRoomReady?.(login, roomId)
              }
            }
          }
          if (
            event.state.roomId &&
            !handlers.isRoomEmotesSettled(event.state.roomId)
          ) {
            handlers.ensureRoomEmotes(login, event.state.roomId)
          }
          handlers.loadRecentMessages(login)
          completePendingReadSyncIfReady()
          markConnectionSyncedIfReady()
          break
        }
        case "self-state":
          updateSelfState(toSelfChatState(event.state))
          break
        case "message":
          handlers.onMessage(event.message)
          break
        case "clear-msg":
          handlers.onClearMsg(event.event)
          break
        case "clear-chat":
          handlers.onClearChat(event.event)
          break
        case "system":
          handlers.onSystem(event.message)
          break
        case "log":
          appendLog(event.text)
          break
        case "auth-failure":
          onAuthFailureRef.current?.("expired")
          break
        case "error":
          appendLog(event.text)
          setConnectionState((prev) => ({
            ...prev,
            lastError: event.text,
          }))
          pendingConnectRef.current?.reject(new Error(event.text))
          pendingConnectRef.current = null
          break
      }
    }

    const attach = (client: TwitchChatClient) => {
      client.setHandler(handleEvent)
      readClientRef.current = client
      return client
    }

    if (readClientRef.current) {
      return attach(readClientRef.current)
    }

    const slot = getReadClientSlot()
    if (slot.client) {
      return attach(slot.client)
    }

    const client = new TwitchChatClient(handleEvent, "read")
    slot.client = client
    return attach(client)
  }, [
    appendLog,
    commitRooms,
    completePendingReadSyncIfReady,
    connectionRecoveryRef,
    handleReadConnectionLost,
    hasAnnouncedConnectedRef,
    markConnectionSyncedIfReady,
    markReadDisconnected,
    pendingConnectRef,
    pendingChatModesNoticeRef,
    readClientRef,
    readFailedChannelsRef,
    readHandlersRef,
    readJoinedChannelsRef,
    roomsRef,
    syncedChannelsRef,
    updateExistingRoom,
    updateSelfState,
  ])

  const getSendClient = React.useCallback(() => {
    const handleEvent = (event: TwitchChatEvent) => {
      const handlers = sendHandlersRef.current
      switch (event.type) {
        case "connection-lost":
          handleSendConnectionLost(event.reason)
          break
        case "connected":
          setSendConnectionState((prev) => ({
            ...prev,
            connected: true,
            connecting: false,
            lastError: null,
          }))
          pendingSendConnectRef.current?.resolve()
          pendingSendConnectRef.current = null
          handlers.probeSendRestrictions()
          markConnectionSyncedIfReady()
          break
        case "disconnected":
          setSendConnectionState((prev) => ({
            ...prev,
            connected: false,
            connecting: connectionRecoveryRef.current ? true : false,
            lastError: event.reason,
          }))
          pendingSendConnectRef.current?.reject(
            new Error(event.reason ?? "Send connection lost")
          )
          pendingSendConnectRef.current = null
          break
        case "self-state":
          updateSelfState(toSelfChatState(event.state))
          {
            const login = normalizeChannelLogin(event.state.channel)
            handlers.onSelfStateChannel(login)
          }
          break
        case "system":
          handlers.onSystemNotice(event.message)
          break
        case "log":
          appendLog(event.text)
          break
        case "auth-failure":
          resolveConnectionRecovery()
          onAuthFailureRef.current?.("expired")
          break
        case "error":
          appendLog(event.text)
          setSendConnectionState((prev) => ({
            ...prev,
            lastError: event.text,
          }))
          pendingSendConnectRef.current?.reject(new Error(event.text))
          pendingSendConnectRef.current = null
          break
      }
    }

    const attach = (client: TwitchChatClient) => {
      client.setHandler(handleEvent)
      sendClientRef.current = client
      return client
    }

    if (sendClientRef.current) {
      return attach(sendClientRef.current)
    }

    const slot = getSendClientSlot()
    if (slot.client) {
      return attach(slot.client)
    }

    const client = new TwitchChatClient(handleEvent, "send")
    slot.client = client
    return attach(client)
  }, [
    appendLog,
    handleSendConnectionLost,
    markConnectionSyncedIfReady,
    resolveConnectionRecovery,
    sendClientRef,
    sendHandlersRef,
    updateSelfState,
  ])

  React.useLayoutEffect(() => {
    if (readClientRef.current || getReadClientSlot().client) {
      getReadClient()
    }
    if (sendClientRef.current || getSendClientSlot().client) {
      getSendClient()
    }
  }, [getReadClient, getSendClient, readClientRef, sendClientRef])

  React.useEffect(() => {
    const readClient = readClientRef
    const sendClient = sendClientRef
    return () => {
      // React Strict Mode remounts immediately in dev; closing here interrupts
      // the in-flight Twitch IRC handshake before the remounted hook reuses it.
      if (import.meta.env.DEV) {
        return
      }

      releaseReadClient(readClient)
      releaseSendClient(sendClient)
    }
  }, [readClientRef, sendClientRef])

  const pruneRemovedChannelState = React.useCallback(
    (removedLogins: string[]) => {
      if (removedLogins.length === 0) {
        return
      }

      flushPendingForLogins(removedLogins)

      const roomIds: string[] = []
      for (const login of removedLogins) {
        readJoinedChannelsRef.current.delete(login)
        readFailedChannelsRef.current.delete(login)
        pendingChatModesNoticeRef.current.delete(login)
        selfStatesRef.current.delete(login)

        const roomId = roomsRef.current[login]?.roomId
        if (roomId) {
          roomIds.push(roomId)
        }
        clearBroadcasterProfileForRoom(roomId, login)
        clearChannelMessageHighlights(login)
        clearChannelInformationCache(login)
        clearIvrCache(login)
      }

      clearHistoryForLogins(removedLogins)
      clearEmotesForRoomIds(roomIds)

      setSelfStates((current) => {
        let changed = false
        const next = { ...current }
        for (const login of removedLogins) {
          if (login in next) {
            delete next[login]
            changed = true
          }
        }
        return changed ? next : current
      })

      removeRooms(removedLogins)
      onRoomsRemovedRef.current?.(removedLogins)
    },
    [
      clearEmotesForRoomIds,
      clearHistoryForLogins,
      flushPendingForLogins,
      pendingChatModesNoticeRef,
      readFailedChannelsRef,
      readJoinedChannelsRef,
      removeRooms,
      roomsRef,
      selfStatesRef,
    ]
  )

  const syncSendConnection = React.useCallback(
    (options: TwitchChatConnectOptions = {}): Promise<void> => {
      const token = options.accessToken?.trim()
      const nick = options.nick?.trim()
      const hasAuth = Boolean(token && nick)
      const connectKey = `${token ?? ""}\u0001${nick ?? ""}`

      if (!hasAuth || syncedChannelsRef.current.length === 0) {
        sendConnectKeyRef.current = ""
        releaseSendClient(sendClientRef)
        if (!hasAuth) {
          senderStateRef.current = createEmptySenderState()
          selfStatesRef.current.clear()
          setSelfStates({})
        }
        setSendConnectionState({
          connected: false,
          connecting: false,
          lastError: null,
        })
        return Promise.resolve()
      }

      if (
        sendClientRef.current?.isConnected &&
        sendConnectKeyRef.current === connectKey
      ) {
        sendHandlersRef.current.probeSendRestrictions()
        return Promise.resolve()
      }

      if (sendClientRef.current) {
        releaseSendClient(sendClientRef)
      }

      sendConnectKeyRef.current = connectKey

      setSendConnectionState((prev) => ({
        ...prev,
        connecting: !prev.connected,
        lastError: null,
      }))

      return new Promise<void>((resolve, reject) => {
        pendingSendConnectRef.current = { resolve, reject }
        getSendClient().openSendSession(options)
      }).catch((error) => {
        devChatLogger.warn("send:connect-failed", error)
        return undefined
      })
    },
    [
      getSendClient,
      selfStatesRef,
      sendClientRef,
      sendConnectKeyRef,
      sendHandlersRef,
      senderStateRef,
      syncedChannelsRef,
    ]
  )

  const syncChannels = React.useCallback(
    (
      channelLogins: string[],
      options: TwitchChatConnectOptions = {}
    ): Promise<void> => {
      const normalized = [
        ...new Set(
          channelLogins.flatMap((login) => {
            const value = normalizeChannelLogin(login)
            return value ? [value] : []
          })
        ),
      ]
      const syncKey = buildSyncChannelsKey(normalized)

      const previous = syncedChannelsRef.current
      const unchanged =
        previous.length === normalized.length &&
        previous.every((login, index) => login === normalized[index])

      const previousSet = new Set(previous)
      for (const login of normalized) {
        if (!previousSet.has(login)) {
          pendingChatModesNoticeRef.current.add(login)
          readFailedChannelsRef.current.delete(login)
        }
      }

      syncedChannelsRef.current = normalized

      if (unchanged && normalized.length > 0 && isReadConnectionSynced()) {
        completePendingReadSyncIfReady()
        return syncSendConnection(options).then(() => {
          markConnectionSyncedIfReady()
        })
      }

      const inFlight = pendingSyncPromiseRef.current
      if (inFlight && inFlight.key === syncKey) {
        void syncSendConnection(options)
        return inFlight.promise
      }

      if (normalized.length === 0) {
        flushAllPending()

        pendingSyncPromiseRef.current = null
        pendingConnectRef.current?.resolve()
        pendingConnectRef.current = null
        pendingSendConnectRef.current?.resolve()
        pendingSendConnectRef.current = null
        readJoinedChannelsRef.current.clear()
        readFailedChannelsRef.current.clear()
        wasFullySyncedRef.current = false
        resolveConnectionRecovery()
        releaseReadClient(readClientRef)
        releaseSendClient(sendClientRef)
        resetRateLimiter()
        clearAllSendBlocks()
        hasAnnouncedConnectedRef.current = false
        clearAllEmoteState()
        selfStatesRef.current.clear()
        setSelfStates({})
        clearAllHistoryState()
        setConnectionState({
          connected: false,
          connecting: false,
          lastError: null,
        })
        setSendConnectionState({
          connected: false,
          connecting: false,
          lastError: null,
        })
        clearAllRooms()
        onAllRoomsClearedRef.current?.()
        pendingChatModesNoticeRef.current.clear()
        return Promise.resolve()
      }

      const normalizedSet = new Set(normalized)
      const removedLogins = previous.filter(
        (login) => !normalizedSet.has(login)
      )
      pruneRemovedChannelState(removedLogins)

      ensureRooms(normalized)

      for (const login of normalized) {
        readHandlersRef.current.loadRecentMessages(login)
      }

      if (pendingConnectRef.current) {
        pendingConnectRef.current.resolve()
        pendingConnectRef.current = null
      }

      setConnectionState((prev) => ({
        ...prev,
        connecting: !prev.connected,
        lastError: null,
      }))

      const readSyncPromise = new Promise<void>((resolve, reject) => {
        pendingConnectRef.current = {
          key: syncKey,
          expectedChannels: normalized,
          resolve,
          reject,
        }
        getReadClient().setChannels(normalized, {})
      })
      completePendingReadSyncIfReady()

      const sendSyncPromise = syncSendConnection(options)
      const promise = readSyncPromise.then(() =>
        sendSyncPromise.then(() => {
          markConnectionSyncedIfReady()
        })
      )

      pendingSyncPromiseRef.current = { key: syncKey, promise }
      void promise
        .finally(() => {
          if (pendingSyncPromiseRef.current?.promise === promise) {
            pendingSyncPromiseRef.current = null
          }
        })
        .catch(() => undefined)

      return promise
    },
    [
      clearAllEmoteState,
      clearAllHistoryState,
      clearAllRooms,
      clearAllSendBlocks,
      completePendingReadSyncIfReady,
      ensureRooms,
      flushAllPending,
      getReadClient,
      hasAnnouncedConnectedRef,
      isReadConnectionSynced,
      markConnectionSyncedIfReady,
      pendingConnectRef,
      pendingSendConnectRef,
      pendingSyncPromiseRef,
      pendingChatModesNoticeRef,
      pruneRemovedChannelState,
      readClientRef,
      readFailedChannelsRef,
      readHandlersRef,
      readJoinedChannelsRef,
      resetRateLimiter,
      resolveConnectionRecovery,
      selfStatesRef,
      sendClientRef,
      syncedChannelsRef,
      syncSendConnection,
      wasFullySyncedRef,
    ]
  )

  return {
    connectionState,
    sendConnectionState,
    syncedChannelsRef,
    sendClientRef,
    selfStatesRef,
    senderStateRef,
    getSendClient,
    getReadClient,
    syncChannels,
    updateSelfState,
    getSelfChatState,
  }
}
