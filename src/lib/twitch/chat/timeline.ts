import { DEFAULT_CHAT_MODES } from "@/lib/chat/room/modes"
import type { DeletedMessagesBehavior } from "@/lib/peepochat/peepochat-config"
import { normalizeChannelLogin } from "@/lib/twitch/channel/channel"
import type {
  TwitchBadge,
  TwitchChatMessage,
  TwitchSelfUserState,
} from "@/lib/twitch/chat/chat"
import type {
  TwitchChatRoomState,
  TwitchSelfChatState,
  TwitchTimelineItem,
} from "@/lib/twitch/chat/types"

export type ChatMessagesDeletedDetail = {
  channelLogin: string
  messageIds: string[]
  messageId?: string
}

export function notifyChatMessagesDeleted(
  channelLogin: string,
  messageIds: string[]
) {
  if (typeof window === "undefined" || messageIds.length === 0) {
    return
  }

  const detail: ChatMessagesDeletedDetail = {
    channelLogin,
    messageIds,
    ...(messageIds.length === 1 ? { messageId: messageIds[0] } : {}),
  }

  window.dispatchEvent(
    new CustomEvent<ChatMessagesDeletedDetail>("peepochat:message-deleted", {
      detail,
    })
  )
}

export function notifyChatMessageDeleted(
  channelLogin: string,
  messageId: string
) {
  notifyChatMessagesDeleted(channelLogin, [messageId])
}

export type TimelineMatchableMessage = {
  id: string
  userId: string | null
  userName: string
}

export function applyDeletedBehaviorToChatEntry(
  entry: Extract<TwitchTimelineItem, { kind: "chat" }>,
  deletedAt: string,
  behavior: DeletedMessagesBehavior
): TwitchTimelineItem | null {
  if (entry.message.deletedAt) {
    return entry
  }

  if (behavior === "remove") {
    return null
  }

  return {
    ...entry,
    message: { ...entry.message, deletedAt },
  }
}

function applyDeletedBehaviorToSuspiciousEntry(
  entry: Extract<TwitchTimelineItem, { kind: "suspicious" }>,
  deletedAt: string,
  behavior: DeletedMessagesBehavior
): TwitchTimelineItem | null {
  if (entry.message.deletedAt) {
    return entry
  }

  if (behavior === "remove") {
    return null
  }

  return {
    ...entry,
    message: { ...entry.message, deletedAt },
  }
}

export function applyDeletedBehaviorToTimeline(
  timeline: TwitchTimelineItem[],
  matches: (message: TimelineMatchableMessage) => boolean,
  deletedAt: string,
  behavior: DeletedMessagesBehavior
): { timeline: TwitchTimelineItem[]; deletedMessageIds: string[] } {
  const next: TwitchTimelineItem[] = []
  const deletedMessageIds: string[] = []

  for (const entry of timeline) {
    if (entry.kind === "chat" && matches(entry.message)) {
      const updated = applyDeletedBehaviorToChatEntry(
        entry,
        deletedAt,
        behavior
      )
      if (updated) {
        next.push(updated)
      }
      deletedMessageIds.push(entry.message.id)
      continue
    }

    if (entry.kind === "suspicious" && matches(entry.message)) {
      const updated = applyDeletedBehaviorToSuspiciousEntry(
        entry,
        deletedAt,
        behavior
      )
      if (updated) {
        next.push(updated)
      }
      deletedMessageIds.push(entry.message.id)
      continue
    }

    next.push(entry)
  }

  return { timeline: next, deletedMessageIds }
}

export function purgeDeletedChatEntries(
  timeline: TwitchTimelineItem[]
): TwitchTimelineItem[] {
  return timeline.filter((entry) => {
    if (entry.kind === "chat" || entry.kind === "suspicious") {
      return entry.message.deletedAt === null
    }
    return true
  })
}

export function purgeMessagesFromUsers(
  timeline: TwitchTimelineItem[],
  matches: (message: TimelineMatchableMessage) => boolean
): TwitchTimelineItem[] {
  return timeline.filter((entry) => {
    if (entry.kind === "chat" || entry.kind === "suspicious") {
      return !matches(entry.message)
    }
    return true
  })
}

export function buildSyncChannelsKey(channelLogins: string[]): string {
  return channelLogins.join("\0")
}

export function toSelfChatState(
  state: TwitchSelfUserState
): TwitchSelfChatState {
  return state
}

export function selfChatStatesEqual(
  left: TwitchSelfChatState,
  right: TwitchSelfChatState
): boolean {
  return (
    left.channel === right.channel &&
    left.roomId === right.roomId &&
    left.displayName === right.displayName &&
    left.color === right.color &&
    left.isBroadcaster === right.isBroadcaster &&
    left.isModerator === right.isModerator &&
    left.isSubscriber === right.isSubscriber &&
    left.isVip === right.isVip &&
    left.badges.length === right.badges.length &&
    left.badges.every(
      (badge, index) =>
        badge.set === right.badges[index]!.set &&
        badge.version === right.badges[index]!.version
    )
  )
}

export function selfStateFromMessage(
  message: TwitchChatMessage
): TwitchSelfChatState {
  return {
    channel: normalizeChannelLogin(message.channel),
    roomId: message.roomId,
    displayName: message.displayName,
    color: message.color,
    badges: message.badges,
    isBroadcaster: message.flags.isBroadcaster,
    isModerator: message.flags.isModerator,
    isSubscriber: message.flags.isSubscriber,
    isVip: message.flags.isVip,
  }
}

export function createEmptyRoom(login: string): TwitchChatRoomState {
  return {
    login,
    roomId: null,
    joined: false,
    joining: true,
    chatModes: { ...DEFAULT_CHAT_MODES },
    timeline: [],
  }
}

export function partitionTimeline(timeline: TwitchTimelineItem[]) {
  const historical: TwitchTimelineItem[] = []
  const live: TwitchTimelineItem[] = []

  for (const entry of timeline) {
    if (entry.isHistorical) {
      historical.push(entry)
    } else {
      live.push(entry)
    }
  }

  return { historical, live }
}

export function partitionTimelineWithKnownIds(timeline: TwitchTimelineItem[]) {
  const historical: TwitchTimelineItem[] = []
  const live: TwitchTimelineItem[] = []
  const knownIds = new Set<string>()

  for (const entry of timeline) {
    knownIds.add(entry.message.id)
    if (entry.isHistorical) {
      historical.push(entry)
    } else {
      live.push(entry)
    }
  }

  return { historical, live, knownIds }
}

export function trimTimeline(
  timeline: TwitchTimelineItem[],
  limit: number
): TwitchTimelineItem[] {
  if (timeline.length <= limit) {
    return timeline
  }

  let historicalCount = 0
  while (
    historicalCount < timeline.length &&
    timeline[historicalCount].isHistorical
  ) {
    historicalCount += 1
  }

  const excess = timeline.length - limit
  const dropHistorical = Math.min(excess, historicalCount)
  const dropLive = excess - dropHistorical
  return timeline.slice(dropHistorical + dropLive)
}

export function appendTimelineWithinLimit(
  timeline: TwitchTimelineItem[],
  items: TwitchTimelineItem[],
  limit: number
): TwitchTimelineItem[] {
  const combinedLength = timeline.length + items.length
  if (combinedLength <= limit) {
    return timeline.concat(items)
  }

  if (items.length >= limit) {
    return items.slice(items.length - limit)
  }

  return timeline.slice(combinedLength - limit).concat(items)
}

export function getTimelineMessageIds(timeline: TwitchTimelineItem[]) {
  const ids = new Set<string>()
  for (const entry of timeline) {
    ids.add(entry.message.id)
  }
  return ids
}

export type RoomTimelineIndex = {
  timeline: TwitchTimelineItem[] | null
  ids: Set<string>
  historicalIds: Set<string>
}

export function createRoomTimelineIndex(): RoomTimelineIndex {
  return {
    timeline: null,
    ids: new Set(),
    historicalIds: new Set(),
  }
}

function rebuildRoomTimelineIndex(
  index: RoomTimelineIndex,
  timeline: TwitchTimelineItem[]
) {
  index.ids.clear()
  index.historicalIds.clear()
  for (const entry of timeline) {
    const id = entry.message.id
    index.ids.add(id)
    if (entry.isHistorical) {
      index.historicalIds.add(id)
    }
  }
  index.timeline = timeline
}

export function appendLiveTimelineWithIndex(
  timeline: TwitchTimelineItem[],
  liveItems: TwitchTimelineItem[],
  limit: number,
  index: RoomTimelineIndex
): {
  timeline: TwitchTimelineItem[]
  addedCount: number
  promotedIds: string[]
  skippedIds: string[]
} {
  if (index.timeline !== timeline) {
    rebuildRoomTimelineIndex(index, timeline)
  }

  const toAdd: TwitchTimelineItem[] = []
  const promotedIds: string[] = []
  const promotedSet = new Set<string>()
  const skippedIds: string[] = []

  for (const item of liveItems) {
    const messageId = item.message.id
    if (index.historicalIds.has(messageId)) {
      index.historicalIds.delete(messageId)
      promotedSet.add(messageId)
      promotedIds.push(messageId)
      toAdd.push(item)
      continue
    }

    if (index.ids.has(messageId)) {
      skippedIds.push(messageId)
      continue
    }

    index.ids.add(messageId)
    toAdd.push(item)
  }

  if (toAdd.length === 0) {
    return {
      timeline,
      addedCount: 0,
      promotedIds,
      skippedIds,
    }
  }

  const base =
    promotedSet.size === 0
      ? timeline
      : timeline.filter(
          (entry) => !(entry.isHistorical && promotedSet.has(entry.message.id))
        )

  const nextTimeline = appendTimelineWithinLimit(base, toAdd, limit)

  if (toAdd.length >= limit) {
    rebuildRoomTimelineIndex(index, nextTimeline)
  } else {
    const dropped = Math.max(
      0,
      base.length + toAdd.length - nextTimeline.length
    )
    for (let i = 0; i < dropped; i += 1) {
      const droppedId = base[i]!.message.id
      index.ids.delete(droppedId)
      index.historicalIds.delete(droppedId)
    }
    index.timeline = nextTimeline
  }

  return {
    timeline: nextTimeline,
    addedCount: toAdd.length,
    promotedIds,
    skippedIds,
  }
}

export type DisconnectTimelineAnchor = {
  lastLiveMessageId: string | null
  lastLiveTimestampMs: number | null
  disconnectedAtMs: number
}

export type MergeReconnectGapResult = {
  timeline: TwitchTimelineItem[]
  insertedItems: TwitchTimelineItem[]
  insertedMessages: TwitchChatMessage[]
  missingMessagesPossible: boolean
}

function parseEntryTimestampMs(entry: TwitchTimelineItem): number | null {
  const parsed = Date.parse(entry.message.receivedAt)
  return Number.isFinite(parsed) ? parsed : null
}

export function captureDisconnectTimelineAnchor(
  timeline: TwitchTimelineItem[],
  disconnectedAtMs = Date.now()
): DisconnectTimelineAnchor {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const entry = timeline[index]!
    if (entry.kind === "chat" && !entry.isHistorical) {
      return {
        lastLiveMessageId: entry.message.id,
        lastLiveTimestampMs: parseEntryTimestampMs(entry),
        disconnectedAtMs,
      }
    }
  }

  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const entry = timeline[index]!
    if (entry.kind === "chat") {
      return {
        lastLiveMessageId: entry.message.id,
        lastLiveTimestampMs: parseEntryTimestampMs(entry),
        disconnectedAtMs,
      }
    }
  }

  return {
    lastLiveMessageId: null,
    lastLiveTimestampMs: null,
    disconnectedAtMs,
  }
}

function findDisconnectInsertBoundary(
  timeline: TwitchTimelineItem[],
  anchor: DisconnectTimelineAnchor
): number {
  if (anchor.lastLiveMessageId !== null) {
    for (let index = timeline.length - 1; index >= 0; index -= 1) {
      if (timeline[index]!.message.id === anchor.lastLiveMessageId) {
        return index + 1
      }
    }
  }

  const cutoffMs = anchor.lastLiveTimestampMs ?? anchor.disconnectedAtMs
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const ts = parseEntryTimestampMs(timeline[index]!)
    if (ts !== null && ts <= cutoffMs) {
      return index + 1
    }
  }

  return timeline.length
}

export function mergeReconnectGapTimeline({
  existingTimeline,
  fetchedMessages,
  anchor,
  limit,
  createGapDivider,
}: {
  existingTimeline: TwitchTimelineItem[]
  fetchedMessages: TwitchTimelineItem[]
  anchor: DisconnectTimelineAnchor
  limit: number
  createGapDivider?: () => TwitchTimelineItem
}): MergeReconnectGapResult {
  const knownIds = getTimelineMessageIds(existingTimeline)
  const insertBoundary = findDisconnectInsertBoundary(existingTimeline, anchor)
  const prefix = existingTimeline.slice(0, insertBoundary)
  const suffix = existingTimeline.slice(insertBoundary)

  const dedupedFetched: TwitchTimelineItem[] = []
  const seenFetchedIds = new Set<string>()
  for (const item of fetchedMessages) {
    if (seenFetchedIds.has(item.message.id)) {
      continue
    }
    seenFetchedIds.add(item.message.id)
    dedupedFetched.push(item)
  }

  let candidates: TwitchTimelineItem[] = []
  let missingMessagesPossible = false

  const anchorIndex =
    anchor.lastLiveMessageId !== null
      ? dedupedFetched.findIndex(
          (item) => item.message.id === anchor.lastLiveMessageId
        )
      : -1

  if (anchorIndex !== -1) {
    candidates = dedupedFetched.slice(anchorIndex + 1)
  } else {
    const prefixChatIds = new Set<string>()
    for (const item of prefix) {
      if (item.kind === "chat") {
        prefixChatIds.add(item.message.id)
      }
    }

    let lastOverlapIndex = -1
    if (prefixChatIds.size > 0) {
      for (let index = dedupedFetched.length - 1; index >= 0; index -= 1) {
        if (prefixChatIds.has(dedupedFetched[index]!.message.id)) {
          lastOverlapIndex = index
          break
        }
      }
    }

    if (lastOverlapIndex !== -1) {
      candidates = dedupedFetched.slice(lastOverlapIndex + 1)
    } else if (dedupedFetched.length === 0) {
      if (anchor.lastLiveMessageId !== null || prefixChatIds.size > 0) {
        missingMessagesPossible = true
      }
    } else {
      const parsedTimestamps = dedupedFetched.map((item) =>
        parseEntryTimestampMs(item)
      )
      const allTimestampsValid = parsedTimestamps.every((ts) => ts !== null)

      if (!allTimestampsValid) {
        missingMessagesPossible = true
      } else if (anchor.lastLiveTimestampMs !== null) {
        let oldestFetchedTs = Number.POSITIVE_INFINITY
        for (const ts of parsedTimestamps) {
          if (ts !== null && ts < oldestFetchedTs) {
            oldestFetchedTs = ts
          }
        }

        if (oldestFetchedTs > anchor.lastLiveTimestampMs) {
          missingMessagesPossible = true
        }

        candidates = dedupedFetched.filter((_, index) => {
          const ts = parsedTimestamps[index]
          return ts !== null && ts > anchor.lastLiveTimestampMs!
        })
      } else if (
        anchor.lastLiveMessageId === null &&
        prefixChatIds.size === 0
      ) {
        candidates = dedupedFetched.filter((_, index) => {
          const ts = parsedTimestamps[index]
          return ts !== null && ts >= anchor.disconnectedAtMs
        })
      } else {
        missingMessagesPossible = true
      }
    }
  }

  const insertedItems: TwitchTimelineItem[] = []
  const insertedMessages: TwitchChatMessage[] = []
  for (const item of candidates) {
    if (knownIds.has(item.message.id)) {
      continue
    }

    const ts = parseEntryTimestampMs(item)
    if (
      anchor.lastLiveTimestampMs !== null &&
      ts !== null &&
      ts < anchor.lastLiveTimestampMs
    ) {
      continue
    }

    knownIds.add(item.message.id)
    const normalizedItem: TwitchTimelineItem = {
      ...item,
      isHistorical: false,
    }
    insertedItems.push(normalizedItem)
    if (normalizedItem.kind === "chat") {
      insertedMessages.push(normalizedItem.message)
    }
  }

  const orderedInserted = insertedItems
    .map((item, index) => ({
      item,
      index,
      ts: parseEntryTimestampMs(item),
    }))
    .sort((left, right) => {
      if (left.ts !== null && right.ts !== null && left.ts !== right.ts) {
        return left.ts - right.ts
      }
      return left.index - right.index
    })
    .map((entry) => entry.item)

  const mergedPostDisconnect: TwitchTimelineItem[] = []
  if (missingMessagesPossible && createGapDivider) {
    const divider = createGapDivider()
    mergedPostDisconnect.push({ ...divider, isHistorical: false })
  }

  let candidateIndex = 0
  let suffixIndex = 0
  while (
    candidateIndex < orderedInserted.length &&
    suffixIndex < suffix.length
  ) {
    const candidate = orderedInserted[candidateIndex]!
    const suffixEntry = suffix[suffixIndex]!
    const candidateTs = parseEntryTimestampMs(candidate)
    const suffixTs = parseEntryTimestampMs(suffixEntry)

    if (candidateTs !== null && suffixTs !== null) {
      if (candidateTs <= suffixTs) {
        mergedPostDisconnect.push(candidate)
        candidateIndex += 1
      } else {
        mergedPostDisconnect.push(suffixEntry)
        suffixIndex += 1
      }
    } else {
      mergedPostDisconnect.push(candidate)
      candidateIndex += 1
    }
  }

  while (candidateIndex < orderedInserted.length) {
    mergedPostDisconnect.push(orderedInserted[candidateIndex]!)
    candidateIndex += 1
  }

  while (suffixIndex < suffix.length) {
    mergedPostDisconnect.push(suffix[suffixIndex]!)
    suffixIndex += 1
  }

  if (orderedInserted.length === 0 && !missingMessagesPossible) {
    return {
      timeline: existingTimeline,
      insertedItems: [],
      insertedMessages: [],
      missingMessagesPossible: false,
    }
  }

  return {
    timeline: trimTimeline([...prefix, ...mergedPostDisconnect], limit),
    insertedItems: orderedInserted,
    insertedMessages,
    missingMessagesPossible,
  }
}

export type SenderState = {
  color: string | null
  badges: TwitchBadge[]
  displayName: string | null
  isBroadcaster: boolean
  isModerator: boolean
  isSubscriber: boolean
  isVip: boolean
}

export function createEmptySenderState(): SenderState {
  return {
    color: null,
    badges: [],
    displayName: null,
    isBroadcaster: false,
    isModerator: false,
    isSubscriber: false,
    isVip: false,
  }
}
