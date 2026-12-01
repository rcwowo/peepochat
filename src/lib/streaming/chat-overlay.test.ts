import { describe, expect, test } from "bun:test"

import { createFakeChatMessageForTest } from "@/test/streaming"
import {
  ChatOverlayRelay,
  OVERLAY_HISTORY_LIMIT,
} from "@/lib/streaming/chat-overlay-relay"
import {
  chatOverlayReducer,
  INITIAL_CHAT_OVERLAY_STATE,
  OVERLAY_FADE_OUT_MS,
  OVERLAY_HOST_TIMEOUT_MS,
  type ChatOverlayState,
} from "@/lib/streaming/chat-overlay-state"
import {
  createEnvelope,
  parseEnvelope,
  type ProtocolMessage,
} from "@/lib/streaming/protocol"
import {
  createDefaultStreamingConfig,
  type ChatOverlayConfig,
} from "@/lib/streaming/streaming-config"
import type { TwitchChatMessage } from "@/lib/twitch/chat/chat"

const EMPTY_CONTEXT = { badges: [], memberBadge: null, sourceChannel: null }

function setup(config: Partial<ChatOverlayConfig> = {}) {
  const clock = { now: 1_000 }
  let chatOverlay: ChatOverlayConfig = {
    ...createDefaultStreamingConfig().chatOverlay,
    ...config,
  }
  let state: ChatOverlayState = INITIAL_CHAT_OVERLAY_STATE
  const sent: ProtocolMessage[] = []

  const deliver = (sender: string, message: ProtocolMessage) => {
    const wire = JSON.parse(JSON.stringify(createEnvelope(sender, message)))
    const envelope = parseEnvelope(wire)
    if (!envelope) {
      throw new Error("The host sent a message overlays can't parse")
    }
    state = chatOverlayReducer(state, {
      type: "envelope",
      envelope,
      overlayId: "overlay",
      now: clock.now,
    })
  }

  const relay = new ChatOverlayRelay({
    hostId: "host",
    config: chatOverlay,
    channelLogin: "streamer",
    now: () => clock.now,
    send: (message) => {
      sent.push(message)
      deliver("host", message)
    },
  })

  return {
    clock,
    relay,
    sent,
    deliver,
    get state() {
      return state
    },
    tick() {
      state = chatOverlayReducer(state, { type: "tick", now: clock.now })
    },
    chat(id: string, partial: Partial<TwitchChatMessage> = {}) {
      relay.handleChatMessage(
        createFakeChatMessageForTest(id, partial),
        EMPTY_CONTEXT
      )
    },
    configure(patch: Partial<ChatOverlayConfig>) {
      chatOverlay = { ...chatOverlay, ...patch }
      relay.setConfig(chatOverlay)
    },
    hello(sender = "overlay") {
      relay.handleEnvelope({ type: "chat-overlay.hello", data: {}, sender })
    },
    ids() {
      return state.messages.map((entry) => entry.message.id)
    },
  }
}

describe("chat overlay", () => {
  test("sends settings and recent messages when an overlay starts", () => {
    const overlay = setup({ fontSizePx: 30 })
    overlay.chat("early")
    expect(overlay.sent).toEqual([])
    overlay.clock.now += 2_000
    overlay.relay.setConnected(true)
    overlay.hello()
    expect(overlay.state.appearance?.fontSizePx).toBe(30)
    expect(overlay.ids()).toEqual(["early"])
    expect(overlay.state.messages[0]?.ageOnArrivalMs).toBe(2_000)
    expect(overlay.relay.overlayCount).toBe(1)
  })

  test("applies setting changes in real time", () => {
    const overlay = setup()
    overlay.relay.setConnected(true)
    overlay.chat("a")
    overlay.configure({ textStyle: "outline" })
    expect(overlay.state.appearance?.textStyle).toBe("outline")
    expect(overlay.sent.at(-1)?.type).toBe("chat-overlay.appearance")
    expect(overlay.ids()).toEqual(["a"])

    const count = overlay.sent.length
    overlay.configure({})
    expect(overlay.sent).toHaveLength(count)
  })

  test("brings messages back when a limit or filter is loosened", () => {
    const overlay = setup({ maxMessages: 1, hideCommands: true })
    overlay.relay.setConnected(true)
    overlay.chat("a")
    overlay.chat("command", { text: "!uptime" })
    overlay.chat("b")
    expect(overlay.ids()).toEqual(["b"])
    overlay.configure({ maxMessages: 10 })
    expect(overlay.ids()).toEqual(["a", "b"])
    overlay.configure({ hideCommands: false })
    expect(overlay.ids()).toEqual(["a", "command", "b"])
    overlay.configure({ hiddenUsers: ["chatter"] })
    expect(overlay.ids()).toEqual([])
  })

  test("brings messages back when their duration is raised again", () => {
    const overlay = setup()
    overlay.relay.setConnected(true)
    overlay.chat("a")
    overlay.clock.now += 10_000
    overlay.configure({ messageDurationSeconds: 1 })
    expect(overlay.ids()).toEqual([])
    overlay.configure({ messageDurationSeconds: 60 })
    expect(overlay.ids()).toEqual(["a"])
    expect(overlay.state.messages[0]?.ageOnArrivalMs).toBe(10_000)
  })

  test("ignores other channels and repeated messages", () => {
    const overlay = setup()
    overlay.relay.setConnected(true)
    overlay.chat("a")
    overlay.chat("a")
    overlay.chat("other", { channel: "someone" })
    expect(overlay.ids()).toEqual(["a"])
    overlay.relay.setChannel("#Someone")
    expect(overlay.ids()).toEqual([])
    overlay.chat("c", { channel: "someone" })
    expect(overlay.ids()).toEqual(["c"])
  })

  test("removes moderated messages from the overlay and its history", () => {
    const overlay = setup()
    overlay.relay.setConnected(true)
    overlay.chat("a")
    overlay.chat("b", { userId: "2", userName: "Spammer" })
    overlay.chat("c")
    overlay.relay.handleModeration({
      kind: "message",
      channel: "someone",
      messageId: "a",
    })
    expect(overlay.ids()).toEqual(["a", "b", "c"])
    overlay.relay.handleModeration({
      kind: "message",
      channel: "streamer",
      messageId: "a",
    })
    overlay.relay.handleModeration({
      kind: "user",
      channel: "streamer",
      userId: null,
      userName: "spammer",
    })
    expect(overlay.ids()).toEqual(["c"])
    overlay.hello()
    expect(overlay.ids()).toEqual(["c"])
    overlay.relay.handleModeration({ kind: "clear", channel: "streamer" })
    overlay.hello()
    expect(overlay.ids()).toEqual([])
  })

  test("drops messages that were moderated while disconnected", () => {
    const overlay = setup()
    overlay.relay.setConnected(true)
    overlay.chat("a")
    overlay.chat("b")
    overlay.relay.setConnected(false)
    overlay.relay.handleModeration({
      kind: "message",
      channel: "streamer",
      messageId: "a",
    })
    expect(overlay.ids()).toEqual(["a", "b"])
    overlay.relay.setConnected(true)
    expect(overlay.ids()).toEqual(["b"])
  })

  test("removes blocked users", () => {
    const overlay = setup()
    overlay.relay.setConnected(true)
    overlay.chat("a")
    overlay.chat("b", { userId: "2" })
    overlay.relay.removeUsers((userId) => userId === "2")
    expect(overlay.ids()).toEqual(["a"])
  })

  test("limits its history", () => {
    const overlay = setup({ maxMessages: 50 })
    overlay.relay.setConnected(true)
    for (let index = 0; index < OVERLAY_HISTORY_LIMIT + 20; index++) {
      overlay.chat(`m${index}`)
    }
    expect(overlay.ids()).toHaveLength(50)
    expect(overlay.ids().at(-1)).toBe(`m${OVERLAY_HISTORY_LIMIT + 19}`)
  })

  test("expires messages after fading them out", () => {
    const overlay = setup({ messageDurationSeconds: 5 })
    overlay.relay.setConnected(true)
    overlay.chat("a")
    overlay.clock.now += 5_000 + OVERLAY_FADE_OUT_MS - 1
    overlay.tick()
    expect(overlay.ids()).toEqual(["a"])
    overlay.clock.now += 1
    overlay.tick()
    expect(overlay.ids()).toEqual([])
    overlay.hello()
    expect(overlay.ids()).toEqual([])
  })

  test("stays bound to one host and clears itself when that host is gone", () => {
    const overlay = setup()
    overlay.relay.setConnected(true)
    overlay.chat("a")
    overlay.deliver("intruder", {
      type: "chat-overlay.remove",
      data: { kind: "all" },
    })
    overlay.deliver("intruder", {
      type: "chat-overlay.snapshot",
      data: {
        overlayId: "another-overlay",
        appearance: overlay.state.appearance!,
        messages: [],
      },
    })
    expect(overlay.ids()).toEqual(["a"])

    overlay.clock.now += OVERLAY_HOST_TIMEOUT_MS - 1
    overlay.relay.handleEnvelope({
      type: "chat-overlay.ping",
      data: { hostId: "host" },
      sender: "overlay",
    })
    overlay.clock.now += 1
    overlay.tick()
    expect(overlay.ids()).toEqual(["a"])

    overlay.clock.now += OVERLAY_HOST_TIMEOUT_MS
    overlay.tick()
    expect(overlay.state.hostId).toBeNull()
    expect(overlay.ids()).toEqual([])
  })

  test("tracks which overlays are open", () => {
    const overlay = setup()
    overlay.relay.setConnected(true)
    overlay.hello("one")
    overlay.hello("two")
    overlay.relay.handleEnvelope({
      type: "chat-overlay.ping",
      data: { hostId: "different-host" },
      sender: "three",
    })
    expect(overlay.relay.overlayCount).toBe(2)
    overlay.clock.now += 30_000
    overlay.hello("two")
    overlay.clock.now += 30_000
    overlay.relay.prunePresence()
    expect(overlay.relay.overlayCount).toBe(1)
    overlay.relay.setConnected(false)
    expect(overlay.relay.overlayCount).toBe(0)
  })

  test("carries message content the overlay needs", () => {
    const overlay = setup()
    overlay.relay.setConnected(true)
    overlay.relay.handleChatMessage(
      createFakeChatMessageForTest("a", {
        text: "@Parent hi Emote",
        emotes: [
          {
            id: "1",
            code: "Emote",
            provider: "7tv",
            imageUrl: "https://cdn.7tv.app/emote/1/1x.webp",
            start: 11,
            end: 15,
          },
        ],
        reply: {
          parentMessageId: "p",
          threadRootMessageId: "p",
          parentDisplayName: "Parent",
          parentUserName: "parent",
          parentBody: "hello",
          parentColor: null,
        },
      }),
      {
        badges: [
          {
            id: "vip:1",
            setId: "vip",
            version: "1",
            title: "VIP",
            description: "VIP",
            imageUrl: "1x",
            imageUrl2x: "2x",
          },
        ],
        memberBadge: {
          id: "9",
          title: "Member",
          description: "",
          imageUrl: "member",
        },
        sourceChannel: null,
      }
    )

    const message = overlay.state.messages[0]!.message
    expect(message.text).toBe("hi Emote")
    expect(message.emotes[0]).toMatchObject({ start: 3, end: 7 })
    expect(message.badges.map((badge) => badge.imageUrl)).toEqual([
      "2x",
      "member",
    ])
    expect(message.reply).toEqual({
      displayName: "Parent",
      color: null,
      text: "hello",
    })
  })
})

describe("parseEnvelope", () => {
  const valid = createEnvelope("overlay", {
    type: "chat-overlay.hello",
    data: {},
  })

  test("accepts its own messages", () => {
    expect(parseEnvelope(valid)).toEqual({
      type: "chat-overlay.hello",
      data: {},
      sender: "overlay",
    })
  })

  test.each([
    null,
    "text",
    {},
    { ...valid, origin: "twitchat" },
    { ...valid, version: 2 },
    { ...valid, sender: "" },
    { ...valid, type: "unknown" },
    { ...valid, type: "chat-overlay.message" },
  ])("rejects %p", (input) => {
    expect(parseEnvelope(input)).toBeNull()
  })
})
