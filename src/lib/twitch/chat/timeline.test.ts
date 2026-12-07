import { afterEach, describe, expect, test } from "bun:test"

import { DEFAULT_CHAT_MODES } from "@/lib/chat/room/modes"
import {
  createChatModesSystemMessage,
  parseIrcPrivmsg,
} from "@/lib/twitch/chat/chat"
import {
  appendLiveTimelineWithIndex,
  appendTimelineWithinLimit,
  applyDeletedBehaviorToTimeline,
  buildSyncChannelsKey,
  captureDisconnectTimelineAnchor,
  createEmptyRoom,
  createRoomTimelineIndex,
  getTimelineMessageIds,
  mergeReconnectGapTimeline,
  notifyChatMessageDeleted,
  notifyChatMessagesDeleted,
  partitionTimeline,
  partitionTimelineWithKnownIds,
  purgeDeletedChatEntries,
  purgeMessagesFromUsers,
  selfChatStatesEqual,
  selfStateFromMessage,
  trimTimeline,
  type TimelineMatchableMessage,
} from "@/lib/twitch/chat/timeline"
import type {
  TwitchSelfChatState,
  TwitchTimelineItem,
} from "@/lib/twitch/chat/types"

const DELETED_AT = "2024-01-01T00:00:00.000Z"

function chat(
  id: string,
  userName: string,
  options: { userId?: string; isHistorical?: boolean; tsMs?: number } = {}
): TwitchTimelineItem {
  const userIdTag = options.userId ? `;user-id=${options.userId}` : ""
  const ts = options.tsMs ?? 1700000000000
  const message = parseIrcPrivmsg(
    `@id=${id};tmi-sent-ts=${ts}${userIdTag} :${userName}!${userName}@${userName}.tmi.twitch.tv PRIVMSG #chan :message ${id}`
  )
  if (!message) throw new Error("fixture failed to parse")
  return { kind: "chat", message, isHistorical: options.isHistorical }
}

function suspicious(id: string, userName: string): TwitchTimelineItem {
  return {
    kind: "suspicious",
    message: {
      id,
      messageId: id,
      channel: "chan",
      roomId: "1",
      userId: `${userName}-id`,
      userName,
      displayName: userName,
      text: "sus",
      emotes: [],
      badges: [],
      color: null,
      bits: null,
      receivedAt: DELETED_AT,
      status: "monitored",
      deletedAt: null,
    },
  }
}

function system(text: string, isHistorical = false): TwitchTimelineItem {
  return {
    kind: "system",
    message: createChatModesSystemMessage({
      channel: "chan",
      roomId: "1",
      text,
      receivedAt: DELETED_AT,
    }),
    isHistorical,
  }
}

function ids(timeline: TwitchTimelineItem[]) {
  return timeline.map((entry) => entry.message.id)
}

const byUser =
  (userName: string) =>
  (message: TimelineMatchableMessage): boolean =>
    message.userName === userName

describe("applyDeletedBehaviorToTimeline", () => {
  test("marks matching chat and suspicious messages as deleted", () => {
    const timeline = [
      chat("1", "spammer"),
      chat("2", "friend"),
      suspicious("3", "spammer"),
      system("spammer joined"),
    ]

    const result = applyDeletedBehaviorToTimeline(
      timeline,
      byUser("spammer"),
      DELETED_AT,
      "strikethrough"
    )

    expect(ids(result.timeline)).toEqual(ids(timeline))
    expect(result.deletedMessageIds).toEqual(["1", "3"])
    const deletedStates = result.timeline.map((entry) =>
      entry.kind === "chat" || entry.kind === "suspicious"
        ? entry.message.deletedAt
        : "n/a"
    )
    expect(deletedStates).toEqual([DELETED_AT, null, DELETED_AT, "n/a"])
  })

  test("does not mutate the original timeline entries", () => {
    const original = chat("1", "spammer")

    applyDeletedBehaviorToTimeline(
      [original],
      byUser("spammer"),
      DELETED_AT,
      "strikethrough"
    )

    expect(original.kind === "chat" && original.message.deletedAt).toBeNull()
  })

  test("removes matching messages with the remove behavior", () => {
    const result = applyDeletedBehaviorToTimeline(
      [chat("1", "spammer"), chat("2", "friend"), suspicious("3", "spammer")],
      byUser("spammer"),
      DELETED_AT,
      "remove"
    )

    expect(ids(result.timeline)).toEqual(["2"])
    expect(result.deletedMessageIds).toEqual(["1", "3"])
  })

  test("keeps the original deletion time for already deleted messages", () => {
    const first = applyDeletedBehaviorToTimeline(
      [chat("1", "spammer")],
      byUser("spammer"),
      DELETED_AT,
      "show-on-hover"
    )
    const second = applyDeletedBehaviorToTimeline(
      first.timeline,
      byUser("spammer"),
      "2025-01-01T00:00:00.000Z",
      "remove"
    )

    expect(second.timeline).toHaveLength(1)
    expect(second.timeline[0]).toBe(first.timeline[0])
    expect(second.deletedMessageIds).toEqual(["1"])
  })
})

describe("purgeDeletedChatEntries", () => {
  test("drops deleted chat and suspicious entries but keeps other kinds", () => {
    const { timeline } = applyDeletedBehaviorToTimeline(
      [
        chat("1", "spammer"),
        suspicious("2", "spammer"),
        chat("3", "friend"),
        system("notice"),
      ],
      byUser("spammer"),
      DELETED_AT,
      "strikethrough"
    )

    expect(ids(purgeDeletedChatEntries(timeline))).toEqual([
      "3",
      timeline[3].message.id,
    ])
  })
})

describe("purgeMessagesFromUsers", () => {
  test("removes chat and suspicious messages from matching users only", () => {
    const timeline = [
      chat("1", "blocked", { userId: "9" }),
      suspicious("2", "blocked"),
      chat("3", "friend", { userId: "8" }),
      system("blocked was banned."),
    ]

    const result = purgeMessagesFromUsers(
      timeline,
      (message) => message.userId === "9" || message.userName === "blocked"
    )

    expect(ids(result)).toEqual(["3", timeline[3].message.id])
  })
})

describe("trimTimeline", () => {
  test("returns the same array when within the limit", () => {
    const timeline = [chat("1", "a"), chat("2", "a")]

    expect(trimTimeline(timeline, 2)).toBe(timeline)
  })

  test("drops the oldest entries first, historical before live", () => {
    const timeline = [
      chat("h1", "a", { isHistorical: true }),
      chat("h2", "a", { isHistorical: true }),
      chat("l1", "a"),
      chat("l2", "a"),
      chat("l3", "a"),
    ]

    expect(ids(trimTimeline(timeline, 4))).toEqual(["h2", "l1", "l2", "l3"])
    expect(ids(trimTimeline(timeline, 2))).toEqual(["l2", "l3"])
  })

  test("handles a zero limit", () => {
    expect(trimTimeline([chat("1", "a")], 0)).toEqual([])
  })
})

describe("appendTimelineWithinLimit", () => {
  const ids = (timeline: TwitchTimelineItem[]) =>
    timeline.map((entry) => entry.message.id)

  test("appends everything when under the limit", () => {
    const timeline = [chat("a", "u1"), chat("b", "u2")]
    const result = appendTimelineWithinLimit(timeline, [chat("c", "u3")], 5)
    expect(ids(result)).toEqual(["a", "b", "c"])
  })

  test("drops the oldest existing entries when over the limit", () => {
    const timeline = [chat("a", "u1"), chat("b", "u2"), chat("c", "u3")]
    const result = appendTimelineWithinLimit(
      timeline,
      [chat("d", "u4"), chat("e", "u5")],
      3
    )
    expect(ids(result)).toEqual(["c", "d", "e"])
  })

  test("keeps only the newest items when a batch exceeds the limit", () => {
    const timeline = [chat("a", "u1"), chat("b", "u2")]
    const batch = ["c", "d", "e", "f", "g"].map((id) => chat(id, "u"))
    const result = appendTimelineWithinLimit(timeline, batch, 3)
    expect(ids(result)).toEqual(["e", "f", "g"])
  })

  test("keeps the whole batch when it exactly matches the limit", () => {
    const timeline = [chat("a", "u1")]
    const batch = ["b", "c", "d"].map((id) => chat(id, "u"))
    const result = appendTimelineWithinLimit(timeline, batch, 3)
    expect(ids(result)).toEqual(["b", "c", "d"])
  })
})

describe("partitionTimeline", () => {
  test("splits historical and live entries preserving order", () => {
    const timeline = [
      chat("h1", "a", { isHistorical: true }),
      system("live notice"),
      chat("l1", "a"),
      system("old notice", true),
    ]

    const { historical, live } = partitionTimeline(timeline)

    expect(ids(historical)).toEqual(["h1", timeline[3].message.id])
    expect(ids(live)).toEqual([timeline[1].message.id, "l1"])
  })

  test("also collects known ids", () => {
    const { knownIds, historical, live } = partitionTimelineWithKnownIds([
      chat("h1", "a", { isHistorical: true }),
      chat("l1", "a"),
    ])

    expect([...knownIds]).toEqual(["h1", "l1"])
    expect(ids(historical)).toEqual(["h1"])
    expect(ids(live)).toEqual(["l1"])
  })
})

describe("getTimelineMessageIds", () => {
  test("collects unique ids across entry kinds", () => {
    expect([
      ...getTimelineMessageIds([
        chat("1", "a"),
        chat("1", "a"),
        suspicious("2", "b"),
      ]),
    ]).toEqual(["1", "2"])
  })
})

describe("buildSyncChannelsKey", () => {
  test("cannot collide for different channel lists", () => {
    expect(buildSyncChannelsKey(["a,b"])).not.toBe(
      buildSyncChannelsKey(["a", "b"])
    )
    expect(buildSyncChannelsKey(["a", "b"])).not.toBe(
      buildSyncChannelsKey(["b", "a"])
    )
  })
})

describe("selfChatStatesEqual", () => {
  const base: TwitchSelfChatState = {
    channel: "chan",
    roomId: "1",
    displayName: "Me",
    color: "#FF0000",
    badges: [{ set: "moderator", version: "1" }],
    isBroadcaster: false,
    isModerator: true,
    isSubscriber: false,
    isVip: false,
  }

  test("treats separate objects with identical fields as equal", () => {
    expect(
      selfChatStatesEqual(base, {
        ...base,
        badges: [{ set: "moderator", version: "1" }],
      })
    ).toBe(true)
  })

  test("detects changed scalar fields", () => {
    expect(selfChatStatesEqual(base, { ...base, color: "#00FF00" })).toBe(false)
    expect(selfChatStatesEqual(base, { ...base, isModerator: false })).toBe(
      false
    )
  })

  test("detects changed badges", () => {
    expect(
      selfChatStatesEqual(base, {
        ...base,
        badges: [{ set: "moderator", version: "2" }],
      })
    ).toBe(false)
    expect(
      selfChatStatesEqual(base, {
        ...base,
        badges: [...base.badges, { set: "subscriber", version: "0" }],
      })
    ).toBe(false)
  })
})

describe("selfStateFromMessage", () => {
  test("derives self state from a parsed chat message", () => {
    const message = parseIrcPrivmsg(
      "@badges=moderator/1;color=#FF0000;display-name=Me;id=1;mod=1;room-id=55;subscriber=1 :me!me@me.tmi.twitch.tv PRIVMSG #Chan :hi"
    )!

    expect(selfStateFromMessage(message)).toEqual({
      channel: "chan",
      roomId: "55",
      displayName: "Me",
      color: "#FF0000",
      badges: [{ set: "moderator", version: "1" }],
      isBroadcaster: false,
      isModerator: true,
      isSubscriber: true,
      isVip: false,
    })
  })
})

describe("createEmptyRoom", () => {
  test("creates a joining room with independent default chat modes", () => {
    const room = createEmptyRoom("chan")
    room.chatModes.slowMode = true

    expect(room).toMatchObject({
      login: "chan",
      roomId: null,
      joined: false,
      joining: true,
      timeline: [],
    })
    expect(DEFAULT_CHAT_MODES.slowMode).toBe(false)
    expect(createEmptyRoom("chan").chatModes.slowMode).toBe(false)
  })
})

describe("notifyChatMessageDeleted", () => {
  const received: unknown[] = []
  const listener = (event: Event) => {
    received.push((event as CustomEvent).detail)
  }

  afterEach(() => {
    window.removeEventListener("peepochat:message-deleted", listener)
    received.length = 0
  })

  test("dispatches a window event with the channel and message id", () => {
    window.addEventListener("peepochat:message-deleted", listener)

    notifyChatMessageDeleted("chan", "msg-1")

    expect(received).toEqual([
      { channelLogin: "chan", messageIds: ["msg-1"], messageId: "msg-1" },
    ])
  })

  test("batches multiple deletions into a single event and skips empty batches", () => {
    window.addEventListener("peepochat:message-deleted", listener)

    notifyChatMessagesDeleted("chan", [])
    notifyChatMessagesDeleted("chan", ["msg-1", "msg-2", "msg-3"])

    expect(received).toEqual([
      { channelLogin: "chan", messageIds: ["msg-1", "msg-2", "msg-3"] },
    ])
  })
})

describe("mergeReconnectGapTimeline", () => {
  const divider = (): TwitchTimelineItem => ({
    kind: "system",
    message: {
      ...createChatModesSystemMessage({
        channel: "chan",
        roomId: "1",
        text: "Some messages may be missing from while you were disconnected.",
        receivedAt: new Date(1700000002500).toISOString(),
      }),
      id: "gap-divider",
    },
    isHistorical: false,
  })

  test("inserts only newer gap messages after pre-disconnect anchor in timestamp order and dedupes", () => {
    const preDisconnect = [
      chat("h1", "a", { isHistorical: true, tsMs: 1700000000100 }),
      chat("l1", "a", { tsMs: 1700000001000 }),
      chat("l2", "a", { tsMs: 1700000002000 }),
    ]
    const anchor = captureDisconnectTimelineAnchor(preDisconnect, 1700000002100)
    const existing = [
      ...preDisconnect,
      chat("l3", "b", { tsMs: 1700000005000 }),
      chat("l4", "b", { tsMs: 1700000006000 }),
    ]

    const fetched = [
      chat("old", "a", { tsMs: 1700000000500 }),
      chat("l1", "a", { tsMs: 1700000001000 }),
      chat("l2", "a", { tsMs: 1700000002000 }),
      chat("g2", "c", { tsMs: 1700000004000 }),
      chat("g1", "c", { tsMs: 1700000003000 }),
      chat("g1", "c", { tsMs: 1700000003000 }),
      chat("l3", "b", { tsMs: 1700000005000 }),
    ]

    const merged = mergeReconnectGapTimeline({
      existingTimeline: existing,
      fetchedMessages: fetched,
      anchor,
      limit: 50,
      createGapDivider: divider,
    })

    expect(merged.missingMessagesPossible).toBe(false)
    expect(ids(merged.timeline)).toEqual([
      "h1",
      "l1",
      "l2",
      "g1",
      "g2",
      "l3",
      "l4",
    ])
    expect(merged.insertedMessages.map((message) => message.id)).toEqual([
      "g2",
      "g1",
    ])
    expect(
      merged.timeline
        .filter((entry) => entry.isHistorical)
        .map((e) => e.message.id)
    ).toEqual(["h1"])
  })

  test("inserts a gap divider when the fetched window no longer overlaps the disconnect anchor", () => {
    const preDisconnect = [
      chat("l1", "a", { tsMs: 1700000001000 }),
      chat("l2", "a", { tsMs: 1700000002000 }),
    ]
    const anchor = captureDisconnectTimelineAnchor(preDisconnect, 1700000002100)
    const existing = [
      ...preDisconnect,
      chat("l3", "b", { tsMs: 1700000009000 }),
    ]
    const fetched = [
      chat("g10", "c", { tsMs: 1700000007000 }),
      chat("g11", "c", { tsMs: 1700000008000 }),
    ]

    const merged = mergeReconnectGapTimeline({
      existingTimeline: existing,
      fetchedMessages: fetched,
      anchor,
      limit: 50,
      createGapDivider: divider,
    })

    expect(merged.missingMessagesPossible).toBe(true)
    expect(ids(merged.timeline)).toEqual([
      "l1",
      "l2",
      "gap-divider",
      "g10",
      "g11",
      "l3",
    ])
  })

  test("uses an earlier overlapping pre-disconnect message when the exact anchor was deleted", () => {
    const preDisconnect = [
      chat("l1", "a", { tsMs: 1700000001000 }),
      chat("l2", "a", { tsMs: 1700000002000 }),
    ]
    const anchor = captureDisconnectTimelineAnchor(preDisconnect, 1700000002100)
    const existing = [
      chat("l1", "a", { tsMs: 1700000001000 }),
      chat("l3", "b", { tsMs: 1700000005000 }),
    ]
    const fetched = [
      chat("l1", "a", { tsMs: 1700000001000 }),
      chat("g1", "c", { tsMs: 1700000003000 }),
    ]

    const merged = mergeReconnectGapTimeline({
      existingTimeline: existing,
      fetchedMessages: fetched,
      anchor,
      limit: 50,
      createGapDivider: divider,
    })

    expect(merged.missingMessagesPossible).toBe(false)
    expect(ids(merged.timeline)).toEqual(["l1", "g1", "l3"])
  })

  test("inserts a gap divider when recent messages returns empty after pre-disconnect traffic", () => {
    const preDisconnect = [chat("l1", "a", { tsMs: 1700000001000 })]
    const anchor = captureDisconnectTimelineAnchor(preDisconnect, 1700000001500)
    const existing = [
      ...preDisconnect,
      chat("l2", "b", { tsMs: 1700000004000 }),
    ]

    const merged = mergeReconnectGapTimeline({
      existingTimeline: existing,
      fetchedMessages: [],
      anchor,
      limit: 50,
      createGapDivider: divider,
    })

    expect(merged.missingMessagesPossible).toBe(true)
    expect(ids(merged.timeline)).toEqual(["l1", "gap-divider", "l2"])
  })

  test("respects the timeline limit when merging gap messages", () => {
    const preDisconnect = [
      chat("l1", "a", { tsMs: 1700000001000 }),
      chat("l2", "a", { tsMs: 1700000002000 }),
    ]
    const anchor = captureDisconnectTimelineAnchor(preDisconnect, 1700000002100)
    const fetched = [
      chat("l2", "a", { tsMs: 1700000002000 }),
      chat("g1", "c", { tsMs: 1700000003000 }),
      chat("g2", "c", { tsMs: 1700000004000 }),
    ]

    const merged = mergeReconnectGapTimeline({
      existingTimeline: preDisconnect,
      fetchedMessages: fetched,
      anchor,
      limit: 3,
      createGapDivider: divider,
    })

    expect(ids(merged.timeline)).toEqual(["l2", "g1", "g2"])
  })
})

describe("appendLiveTimelineWithIndex", () => {
  test("dedupes across batches, promotes historical rows, evicts at limit, and heals on external mutation", () => {
    const index = createRoomTimelineIndex()
    let timeline = [
      chat("h1", "a", { isHistorical: true }),
      chat("h2", "a", { isHistorical: true }),
      chat("l1", "b"),
    ]

    const first = appendLiveTimelineWithIndex(
      timeline,
      [chat("l1", "b"), chat("l2", "b"), chat("l2", "b")],
      4,
      index
    )
    timeline = first.timeline
    expect(ids(timeline)).toEqual(["h1", "h2", "l1", "l2"])
    expect(first.addedCount).toBe(1)
    expect(first.skippedIds).toEqual(["l1", "l2"])

    const promoted = appendLiveTimelineWithIndex(
      timeline,
      [chat("h2", "a"), chat("l3", "c")],
      4,
      index
    )
    timeline = promoted.timeline
    expect(ids(timeline)).toEqual(["l1", "l2", "h2", "l3"])
    expect(promoted.promotedIds).toEqual(["h2"])
    expect(timeline.some((entry) => entry.isHistorical)).toBe(false)

    const afterEvict = appendLiveTimelineWithIndex(
      timeline,
      [chat("h1", "a")],
      4,
      index
    )
    timeline = afterEvict.timeline
    expect(ids(timeline)).toEqual(["l2", "h2", "l3", "h1"])

    const externallyReplaced = timeline.filter(
      (entry) => entry.message.id !== "h2"
    )
    const healed = appendLiveTimelineWithIndex(
      externallyReplaced,
      [chat("h2", "a")],
      4,
      index
    )
    expect(ids(healed.timeline)).toEqual(["l2", "l3", "h1", "h2"])
  })
})
