import * as React from "react"

import type { ChatEmotesApi } from "@/hooks/twitch/chat/use-chat-emotes"
import type { RoomStore } from "@/hooks/twitch/chat/use-room-store"
import type { TimelineApi } from "@/hooks/twitch/chat/use-timeline"
import { useLazyRef } from "@/hooks/use-lazy-ref"
import { useRetainedRef } from "@/hooks/use-retained-ref"
import { devFetchLogger } from "@/lib/dev-logger"
import {
  createRecentMessagesStatusMessage,
  fetchRecentMessages,
  RECENT_MESSAGES_CONCURRENCY,
  RECENT_MESSAGES_ERROR_TEXT,
  RECENT_MESSAGES_GAP_DIVIDER_TEXT,
  RECENT_MESSAGES_UNAVAILABLE_TEXT,
} from "@/lib/chat/threads/recent-messages"
import type { DeletedMessagesBehavior } from "@/lib/peepochat/peepochat-config"
import { normalizeChannelLogin } from "@/lib/twitch/channel/channel"
import type { TwitchChatMessage } from "@/lib/twitch/chat/chat"
import {
  captureDisconnectTimelineAnchor,
  type DisconnectTimelineAnchor,
} from "@/lib/twitch/chat/timeline"

type UseRecentMessagesOptions = {
  roomStore: RoomStore
  timeline: TimelineApi
  emotes: ChatEmotesApi
  syncedChannelsRef: React.MutableRefObject<string[]>
  hideBlockedUsersRef: React.MutableRefObject<boolean>
  isUserBlockedRef: React.MutableRefObject<
    (userId?: string | null, login?: string | null) => boolean
  >
  onHistoricalMessagesRef?: React.RefObject<
    ((messages: TwitchChatMessage[]) => void) | null
  >
}

export function useRecentMessages({
  roomStore,
  timeline,
  emotes,
  syncedChannelsRef,
  hideBlockedUsersRef,
  isUserBlockedRef,
  onHistoricalMessagesRef,
}: UseRecentMessagesOptions) {
  const { roomsRef, updateRoom } = roomStore
  const {
    liveMessageLimitRef,
    deletedMessagesBehaviorRef,
    prependHistoricalTimeline,
    mergeReconnectTimeline,
    insertDisconnectGapDivider,
    appendRoomSystemMessage,
    clearHistoricalTimeline,
    flushPendingForLogins,
  } = timeline
  const {
    emoteCatalogsRef,
    ensureRoomEmotes,
    hydrateRoomMessage,
    roomEmotesSettledRef,
  } = emotes

  const recentMessagesEnabledRef = React.useRef(true)
  const historyFetchLimitRef = React.useRef(0)
  const historyLoadedRef = useRetainedRef(
    "recent-history-loaded",
    () => new Set<string>()
  )
  const historyLoadingRef = useLazyRef(() => new Set<string>())
  const historyErrorNotifiedRef = useLazyRef(() => new Set<string>())
  const pendingReconnectBackfillRef = useLazyRef(
    () => new Map<string, DisconnectTimelineAnchor>()
  )
  const recentMessagesGenerationRef = React.useRef(0)
  const recentMessagesQueueRef = React.useRef<string[]>([])
  const recentMessagesQueuedRef = useLazyRef(() => new Set<string>())
  const recentMessagesActiveRef = React.useRef(0)
  const loadingListenersRef = useLazyRef(
    () => new Map<string, Set<() => void>>()
  )

  const notifyRecentMessagesLoading = React.useCallback(
    (login: string) => {
      const listeners = loadingListenersRef.current.get(login)
      if (!listeners) {
        return
      }

      for (const listener of listeners) {
        listener()
      }
    },
    [loadingListenersRef]
  )

  const isRecentMessagesLoading = React.useCallback(
    (login: string): boolean => {
      if (!recentMessagesEnabledRef.current) {
        return false
      }

      const normalized = normalizeChannelLogin(login)
      if (historyLoadedRef.current.has(normalized)) {
        return false
      }

      if (
        historyLoadingRef.current.has(normalized) ||
        recentMessagesQueuedRef.current.has(normalized)
      ) {
        return true
      }

      if (historyErrorNotifiedRef.current.has(normalized)) {
        return false
      }

      return syncedChannelsRef.current.includes(normalized)
    },
    [
      historyErrorNotifiedRef,
      historyLoadedRef,
      historyLoadingRef,
      recentMessagesEnabledRef,
      recentMessagesQueuedRef,
      syncedChannelsRef,
    ]
  )

  const subscribeToRecentMessagesLoading = React.useCallback(
    (login: string, listener: () => void) => {
      const normalized = normalizeChannelLogin(login)
      let set = loadingListenersRef.current.get(normalized)
      if (!set) {
        set = new Set()
        loadingListenersRef.current.set(normalized, set)
      }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0) {
          loadingListenersRef.current.delete(normalized)
        }
      }
    },
    [loadingListenersRef]
  )

  const shouldApplyRecentMessagesFetch = React.useCallback(
    (normalized: string, generation: number) => {
      return (
        recentMessagesEnabledRef.current &&
        syncedChannelsRef.current.includes(normalized) &&
        recentMessagesGenerationRef.current === generation
      )
    },
    [syncedChannelsRef]
  )

  const clearRecentMessagesQueue = React.useCallback(() => {
    recentMessagesQueueRef.current = []
    recentMessagesQueuedRef.current.clear()
    recentMessagesGenerationRef.current += 1
  }, [
    recentMessagesGenerationRef,
    recentMessagesQueueRef,
    recentMessagesQueuedRef,
  ])

  const drainRecentMessagesQueue = React.useCallback(() => {
    const runNext = () => {
      while (
        recentMessagesActiveRef.current < RECENT_MESSAGES_CONCURRENCY &&
        recentMessagesQueueRef.current.length > 0
      ) {
        const normalized = recentMessagesQueueRef.current.shift()
        if (!normalized) {
          continue
        }

        recentMessagesActiveRef.current += 1
        const generation = recentMessagesGenerationRef.current

        void (async () => {
          if (!shouldApplyRecentMessagesFetch(normalized, generation)) {
            return
          }

          historyLoadingRef.current.add(normalized)
          notifyRecentMessagesLoading(normalized)

          devFetchLogger.debugLazy(() => [
            "recent-messages:start",
            { channel: normalized },
          ])

          const fetchLimit = liveMessageLimitRef.current
          const reconnectAnchor =
            pendingReconnectBackfillRef.current.get(normalized) ?? null

          try {
            const outcome = await fetchRecentMessages(normalized, fetchLimit)

            if (shouldApplyRecentMessagesFetch(normalized, generation)) {
              devFetchLogger.debugLazy(() => [
                "recent-messages:outcome",
                {
                  channel: normalized,
                  status: outcome.status,
                  reconnect: reconnectAnchor !== null,
                  messageCount:
                    outcome.status === "success" ? outcome.messages.length : 0,
                  error:
                    outcome.status === "error" ? outcome.message : undefined,
                },
              ])

              if (reconnectAnchor !== null) {
                const currentAnchor =
                  pendingReconnectBackfillRef.current.get(normalized)
                if (currentAnchor === reconnectAnchor) {
                  pendingReconnectBackfillRef.current.delete(normalized)
                }

                const createGapDivider = () => ({
                  kind: "system" as const,
                  message: createRecentMessagesStatusMessage(
                    normalized,
                    RECENT_MESSAGES_GAP_DIVIDER_TEXT
                  ),
                  isHistorical: false,
                })

                if (outcome.status === "success") {
                  const roomId =
                    outcome.messages.find((message) => message.roomId)
                      ?.roomId ??
                    roomsRef.current[normalized]?.roomId ??
                    null

                  if (roomId) {
                    updateRoom(normalized, (room) => ({
                      ...room,
                      roomId: room.roomId ?? roomId,
                    }))
                    if (!roomEmotesSettledRef.current.has(roomId)) {
                      ensureRoomEmotes(normalized, roomId)
                    }
                  }

                  const catalog = roomId
                    ? (emoteCatalogsRef.current.get(roomId) ?? null)
                    : null

                  const hideDeletedMessages =
                    deletedMessagesBehaviorRef.current === "remove"

                  const gapMessages = outcome.messages.filter(
                    (message) =>
                      !hideDeletedMessages || message.deletedAt === null
                  )

                  const { insertedMessages } = mergeReconnectTimeline(
                    normalized,
                    gapMessages.map((message) => {
                      const resolvedMessage =
                        roomId && !message.roomId
                          ? { ...message, roomId }
                          : message

                      return {
                        kind: "chat" as const,
                        message: hydrateRoomMessage(resolvedMessage, catalog),
                        isHistorical: false,
                      }
                    }),
                    reconnectAnchor,
                    createGapDivider
                  )

                  if (insertedMessages.length > 0) {
                    onHistoricalMessagesRef?.current?.(insertedMessages)
                  }
                  historyLoadedRef.current.add(normalized)
                } else {
                  insertDisconnectGapDivider(
                    normalized,
                    reconnectAnchor,
                    createGapDivider()
                  )
                }
              } else {
                switch (outcome.status) {
                  case "success": {
                    historyFetchLimitRef.current = Math.max(
                      historyFetchLimitRef.current,
                      fetchLimit
                    )

                    if (outcome.messages.length === 0) {
                      historyLoadedRef.current.add(normalized)
                      break
                    }

                    const roomId =
                      outcome.messages.find((message) => message.roomId)
                        ?.roomId ??
                      roomsRef.current[normalized]?.roomId ??
                      null

                    if (roomId) {
                      updateRoom(normalized, (room) => ({
                        ...room,
                        roomId: room.roomId ?? roomId,
                      }))
                      if (!roomEmotesSettledRef.current.has(roomId)) {
                        ensureRoomEmotes(normalized, roomId)
                      }
                    }

                    const catalog = roomId
                      ? (emoteCatalogsRef.current.get(roomId) ?? null)
                      : null

                    const hideDeletedMessages =
                      deletedMessagesBehaviorRef.current === "remove"

                    const historicalMessages = outcome.messages.filter(
                      (message) =>
                        !hideDeletedMessages || message.deletedAt === null
                    )

                    prependHistoricalTimeline(
                      normalized,
                      historicalMessages.map((message) => {
                        const resolvedMessage =
                          roomId && !message.roomId
                            ? { ...message, roomId }
                            : message

                        return {
                          kind: "chat" as const,
                          message: hydrateRoomMessage(resolvedMessage, catalog),
                          isHistorical: true,
                        }
                      })
                    )

                    const highlightMessages = hideBlockedUsersRef.current
                      ? historicalMessages.filter(
                          (message) =>
                            !isUserBlockedRef.current(
                              message.userId,
                              message.userName
                            )
                        )
                      : historicalMessages
                    if (highlightMessages.length > 0) {
                      onHistoricalMessagesRef?.current?.(highlightMessages)
                    }

                    historyLoadedRef.current.add(normalized)
                    break
                  }
                  case "unavailable": {
                    historyLoadedRef.current.add(normalized)
                    appendRoomSystemMessage(
                      normalized,
                      createRecentMessagesStatusMessage(
                        normalized,
                        RECENT_MESSAGES_UNAVAILABLE_TEXT
                      )
                    )
                    break
                  }
                  case "error": {
                    if (historyErrorNotifiedRef.current.has(normalized)) {
                      break
                    }

                    historyErrorNotifiedRef.current.add(normalized)
                    appendRoomSystemMessage(
                      normalized,
                      createRecentMessagesStatusMessage(
                        normalized,
                        RECENT_MESSAGES_ERROR_TEXT
                      )
                    )
                  }
                }
              }
            } else {
              devFetchLogger.debugLazy(() => [
                "recent-messages:stale",
                { channel: normalized },
              ])
            }
          } finally {
            historyLoadingRef.current.delete(normalized)
            recentMessagesQueuedRef.current.delete(normalized)
            notifyRecentMessagesLoading(normalized)
            recentMessagesActiveRef.current -= 1
            runNext()
          }
        })()
      }
    }

    runNext()
  }, [
    appendRoomSystemMessage,
    deletedMessagesBehaviorRef,
    emoteCatalogsRef,
    ensureRoomEmotes,
    hideBlockedUsersRef,
    historyErrorNotifiedRef,
    historyFetchLimitRef,
    historyLoadedRef,
    historyLoadingRef,
    hydrateRoomMessage,
    insertDisconnectGapDivider,
    isUserBlockedRef,
    liveMessageLimitRef,
    mergeReconnectTimeline,
    notifyRecentMessagesLoading,
    onHistoricalMessagesRef,
    pendingReconnectBackfillRef,
    prependHistoricalTimeline,
    recentMessagesActiveRef,
    recentMessagesGenerationRef,
    recentMessagesQueueRef,
    recentMessagesQueuedRef,
    roomEmotesSettledRef,
    roomsRef,
    shouldApplyRecentMessagesFetch,
    updateRoom,
  ])

  const markReadDisconnected = React.useCallback(
    (logins: string[]) => {
      if (logins.length === 0) {
        return
      }

      const normalizedLogins = logins
        .map((login) => normalizeChannelLogin(login))
        .filter(Boolean)
      flushPendingForLogins(normalizedLogins)

      const disconnectedAtMs = Date.now()
      for (const normalized of normalizedLogins) {
        if (pendingReconnectBackfillRef.current.has(normalized)) {
          continue
        }

        const room = roomsRef.current[normalized]
        const hasLoadedOrMessages =
          historyLoadedRef.current.has(normalized) ||
          (room?.timeline.length ?? 0) > 0
        if (!hasLoadedOrMessages) {
          continue
        }

        pendingReconnectBackfillRef.current.set(
          normalized,
          captureDisconnectTimelineAnchor(
            room?.timeline ?? [],
            disconnectedAtMs
          )
        )
      }
    },
    [
      flushPendingForLogins,
      historyLoadedRef,
      pendingReconnectBackfillRef,
      roomsRef,
    ]
  )

  const loadRecentMessages = React.useCallback(
    (login: string) => {
      const normalized = normalizeChannelLogin(login)
      const reconnectAnchor =
        pendingReconnectBackfillRef.current.get(normalized) ?? null

      if (!recentMessagesEnabledRef.current) {
        if (reconnectAnchor) {
          pendingReconnectBackfillRef.current.delete(normalized)
          insertDisconnectGapDivider(normalized, reconnectAnchor, {
            kind: "system",
            message: createRecentMessagesStatusMessage(
              normalized,
              RECENT_MESSAGES_GAP_DIVIDER_TEXT
            ),
            isHistorical: false,
          })
        }
        return
      }

      if (
        (!reconnectAnchor && historyLoadedRef.current.has(normalized)) ||
        historyLoadingRef.current.has(normalized) ||
        recentMessagesQueuedRef.current.has(normalized)
      ) {
        return
      }

      recentMessagesQueuedRef.current.add(normalized)
      notifyRecentMessagesLoading(normalized)
      recentMessagesQueueRef.current.push(normalized)
      drainRecentMessagesQueue()
    },
    [
      drainRecentMessagesQueue,
      historyLoadedRef,
      historyLoadingRef,
      insertDisconnectGapDivider,
      notifyRecentMessagesLoading,
      pendingReconnectBackfillRef,
      recentMessagesEnabledRef,
      recentMessagesQueuedRef,
      recentMessagesQueueRef,
    ]
  )

  const setRecentMessagesEnabled = React.useCallback(
    (enabled: boolean) => {
      const wasEnabled = recentMessagesEnabledRef.current
      recentMessagesEnabledRef.current = enabled

      if (!enabled) {
        const loadingChannels = new Set([
          ...historyLoadingRef.current,
          ...recentMessagesQueuedRef.current,
        ])
        historyLoadedRef.current.clear()
        historyLoadingRef.current.clear()
        historyErrorNotifiedRef.current.clear()
        historyFetchLimitRef.current = 0
        clearRecentMessagesQueue()
        for (const login of loadingChannels) {
          notifyRecentMessagesLoading(login)
        }
        if (wasEnabled) {
          clearHistoricalTimeline()
        }
        return
      }

      if (!wasEnabled) {
        historyLoadedRef.current.clear()
        historyErrorNotifiedRef.current.clear()
        historyFetchLimitRef.current = 0
        for (const login of syncedChannelsRef.current) {
          loadRecentMessages(login)
        }
      }
    },
    [
      clearHistoricalTimeline,
      clearRecentMessagesQueue,
      historyErrorNotifiedRef,
      historyFetchLimitRef,
      historyLoadedRef,
      historyLoadingRef,
      loadRecentMessages,
      notifyRecentMessagesLoading,
      recentMessagesEnabledRef,
      recentMessagesQueuedRef,
      syncedChannelsRef,
    ]
  )

  const clearHistoryForLogins = React.useCallback(
    (logins: string[]) => {
      const removed = new Set(logins)
      for (const login of logins) {
        historyLoadedRef.current.delete(login)
        historyLoadingRef.current.delete(login)
        historyErrorNotifiedRef.current.delete(login)
        pendingReconnectBackfillRef.current.delete(login)
        recentMessagesQueuedRef.current.delete(login)
        notifyRecentMessagesLoading(login)
      }

      if (recentMessagesQueueRef.current.length > 0) {
        recentMessagesQueueRef.current = recentMessagesQueueRef.current.filter(
          (login) => !removed.has(login)
        )
      }
    },
    [
      historyErrorNotifiedRef,
      historyLoadedRef,
      historyLoadingRef,
      notifyRecentMessagesLoading,
      pendingReconnectBackfillRef,
      recentMessagesQueueRef,
      recentMessagesQueuedRef,
    ]
  )

  const handleDeletedMessagesBehaviorChange = React.useCallback(
    (previous: DeletedMessagesBehavior, behavior: DeletedMessagesBehavior) => {
      if (
        previous !== "remove" ||
        behavior === "remove" ||
        !recentMessagesEnabledRef.current
      ) {
        return
      }

      for (const login of syncedChannelsRef.current) {
        historyLoadedRef.current.delete(login)
        historyErrorNotifiedRef.current.delete(login)
      }

      clearHistoricalTimeline()

      for (const login of syncedChannelsRef.current) {
        loadRecentMessages(login)
      }
    },
    [
      clearHistoricalTimeline,
      historyErrorNotifiedRef,
      historyLoadedRef,
      loadRecentMessages,
      recentMessagesEnabledRef,
      syncedChannelsRef,
    ]
  )

  const clearAllHistoryState = React.useCallback(() => {
    const loadingChannels = new Set([
      ...historyLoadingRef.current,
      ...recentMessagesQueuedRef.current,
    ])
    historyLoadedRef.current.clear()
    historyLoadingRef.current.clear()
    historyErrorNotifiedRef.current.clear()
    pendingReconnectBackfillRef.current.clear()
    clearRecentMessagesQueue()
    for (const login of loadingChannels) {
      notifyRecentMessagesLoading(login)
    }
  }, [
    clearRecentMessagesQueue,
    historyErrorNotifiedRef,
    historyLoadedRef,
    historyLoadingRef,
    notifyRecentMessagesLoading,
    pendingReconnectBackfillRef,
    recentMessagesQueuedRef,
  ])

  return {
    loadRecentMessages,
    markReadDisconnected,
    setRecentMessagesEnabled,
    handleDeletedMessagesBehaviorChange,
    clearRecentMessagesQueue,
    clearHistoryForLogins,
    clearAllHistoryState,
    isRecentMessagesLoading,
    subscribeToRecentMessagesLoading,
  }
}

export type RecentMessagesApi = ReturnType<typeof useRecentMessages>
