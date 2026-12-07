import { afterEach, describe, expect, test } from "bun:test"
import * as React from "react"
import { createRoot } from "react-dom/client"

import {
  pruneVirtualizerItemSizeCache,
  reconcilePausedTimeline,
  useChatScroll,
  type ChatScrollLayout,
} from "@/hooks/chat-ui/use-chat-scroll"
import type { TwitchTimelineItem } from "@/lib/twitch/chat/types"

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const BASE_LAYOUT: ChatScrollLayout = {
  metrics: {
    fontSizePx: 14,
    lineHeightPx: 20,
    rowPaddingY: 4,
    emoteSizePx: 28,
    emoteMarginPx: 2,
    extraRowPaddingPx: 0,
    badgeSizePx: 16,
    gifMaxHeightPx: 120,
  },
  showTwitchBadges: true,
  timestampFormat: "none",
  messageSeparators: false,
  gifAppearance: "display",
}

function makeMessage(id: string, text = "hello"): TwitchTimelineItem {
  return {
    kind: "chat",
    message: {
      id,
      channel: "alpha",
      roomId: "1",
      sourceRoomId: null,
      userId: "u1",
      userName: "viewer",
      displayName: "viewer",
      text,
      color: null,
      receivedAt: "2026-01-01T00:00:00.000Z",
      badges: [],
      badgeInfo: [],
      emotes: [],
      gifs: [],
      reply: null,
      bits: null,
      deletedAt: null,
      flags: {
        isBroadcaster: false,
        isModerator: false,
        isSubscriber: false,
        isVip: false,
        isFirst: false,
        isAction: false,
      },
    },
  }
}

describe("useChatScroll", () => {
  const originalResizeObserver = globalThis.ResizeObserver
  const originalRAF = window.requestAnimationFrame
  const originalCancelRAF = window.cancelAnimationFrame

  afterEach(() => {
    document.body.innerHTML = ""
    globalThis.ResizeObserver = originalResizeObserver
    window.requestAnimationFrame = originalRAF
    window.cancelAnimationFrame = originalCancelRAF
  })

  test("does not recreate ResizeObserver or input listeners on message arrivals and pauses reliably on scroll up", () => {
    let observeCalls = 0
    let disconnectCalls = 0

    class MockResizeObserver {
      private callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
      }
      observe(target: Element) {
        observeCalls += 1
        this.callback(
          [{ target } as unknown as ResizeObserverEntry],
          this as unknown as ResizeObserver
        )
      }
      unobserve() {}
      disconnect() {
        disconnectCalls += 1
      }
    }

    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver

    let rafId = 1
    const rafQueue = new Map<number, FrameRequestCallback>()
    window.requestAnimationFrame = (cb) => {
      const id = rafId++
      rafQueue.set(id, cb)
      return id
    }
    window.cancelAnimationFrame = (id) => {
      rafQueue.delete(id)
    }

    const flushRaf = () => {
      const entries = [...rafQueue.entries()]
      rafQueue.clear()
      for (const [, cb] of entries) {
        cb(performance.now())
      }
    }

    let addWheelCount = 0
    let latestState: ReturnType<typeof useChatScroll> | null = null
    let attachedEl: HTMLDivElement | null = null

    function Probe({ timeline }: { timeline: TwitchTimelineItem[] }) {
      const scroll = useChatScroll({
        timeline,
        channelLogin: "alpha",
        layout: BASE_LAYOUT,
      })
      latestState = scroll

      if (scroll.displayedTimeline.length === 0) {
        return React.createElement("div", null, "empty")
      }

      return React.createElement("div", {
        ref: (node: HTMLDivElement | null) => {
          if (node && node !== attachedEl) {
            const origAdd = node.addEventListener.bind(node)
            node.addEventListener = ((
              type: string,
              listener: EventListenerOrEventListenerObject,
              options?: boolean | AddEventListenerOptions
            ) => {
              if (type === "wheel") {
                addWheelCount += 1
              }
              return origAdd(type, listener, options)
            }) as typeof node.addEventListener
            Object.defineProperty(node, "clientHeight", {
              configurable: true,
              value: 400,
            })
            Object.defineProperty(node, "clientWidth", {
              configurable: true,
              value: 320,
            })
            Object.defineProperty(node, "scrollHeight", {
              configurable: true,
              value: 2000,
            })
            node.scrollTop = 1600
            attachedEl = node
          }
          scroll.chatContainerRef.current = node
        },
        onScroll: scroll.handleChatScroll,
      })
    }

    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)

    const renderWith = (timeline: TwitchTimelineItem[]) => {
      React.act(() => {
        root.render(React.createElement(Probe, { timeline }))
      })
    }

    try {
      renderWith([])
      expect(observeCalls).toBe(0)
      expect(addWheelCount).toBe(0)

      const first = [makeMessage("m1")]
      renderWith(first)
      const initialObserveCalls = observeCalls
      expect(initialObserveCalls).toBeGreaterThanOrEqual(1)
      expect(disconnectCalls).toBe(0)
      expect(addWheelCount).toBe(1)

      const second = [...first, makeMessage("m2")]
      renderWith(second)
      const third = [...second, makeMessage("m3")]
      renderWith(third)

      expect(observeCalls).toBe(initialObserveCalls)
      expect(disconnectCalls).toBe(0)
      expect(addWheelCount).toBe(1)

      for (let i = 0; i < 6; i += 1) {
        flushRaf()
      }

      expect(attachedEl).not.toBeNull()
      attachedEl!.scrollTop = 1200
      React.act(() => {
        latestState!.handleChatScroll({
          currentTarget: attachedEl!,
        } as unknown as React.UIEvent<HTMLDivElement>)
      })

      expect(latestState!.isScrollPaused).toBe(true)

      React.act(() => {
        latestState!.resumeScroll("auto")
      })
      expect(latestState!.isScrollPaused).toBe(false)
    } finally {
      React.act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  test("coalesces pinned-to-bottom scroll writes within a single animation frame when at cap", () => {
    let rafId = 1
    const rafQueue = new Map<number, FrameRequestCallback>()
    window.requestAnimationFrame = (cb) => {
      const id = rafId++
      rafQueue.set(id, cb)
      return id
    }
    window.cancelAnimationFrame = (id) => {
      rafQueue.delete(id)
    }

    const flushOneFrame = () => {
      const entries = [...rafQueue.entries()]
      rafQueue.clear()
      for (const [, cb] of entries) {
        cb(performance.now())
      }
    }

    let scrollTopWrites = 0
    let currentScrollTop = 0
    let attachedEl: HTMLDivElement | null = null

    function Probe({ timeline }: { timeline: TwitchTimelineItem[] }) {
      const scroll = useChatScroll({
        timeline,
        channelLogin: "alpha",
        layout: BASE_LAYOUT,
      })

      if (scroll.displayedTimeline.length === 0) {
        return null
      }

      return React.createElement("div", {
        ref: (node: HTMLDivElement | null) => {
          if (node && node !== attachedEl) {
            Object.defineProperty(node, "clientHeight", {
              configurable: true,
              value: 400,
            })
            Object.defineProperty(node, "clientWidth", {
              configurable: true,
              value: 320,
            })
            Object.defineProperty(node, "scrollHeight", {
              configurable: true,
              value: 2000,
            })
            Object.defineProperty(node, "scrollTop", {
              configurable: true,
              get: () => currentScrollTop,
              set: (value: number) => {
                scrollTopWrites += 1
                currentScrollTop = value
              },
            })
            node.scrollTo = ((arg: ScrollToOptions | number) => {
              scrollTopWrites += 1
              if (typeof arg === "number") {
                currentScrollTop = arg
              } else if (typeof arg.top === "number") {
                currentScrollTop = arg.top
              }
            }) as typeof node.scrollTo
            attachedEl = node
          }
          scroll.chatContainerRef.current = node
        },
        onScroll: scroll.handleChatScroll,
      })
    }

    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)

    const renderWith = (timeline: TwitchTimelineItem[]) => {
      React.act(() => {
        root.render(React.createElement(Probe, { timeline }))
      })
    }

    try {
      const initial = [
        makeMessage("m1", "short"),
        makeMessage("m2", "short"),
        makeMessage("m3", "short"),
      ]
      renderWith(initial)
      flushOneFrame()
      flushOneFrame()
      flushOneFrame()

      scrollTopWrites = 0
      rafQueue.clear()

      const shiftedAtCap = [
        initial[1],
        initial[2],
        makeMessage(
          "m4",
          "a much longer message that wraps onto multiple lines and changes the estimated total virtualizer height at the room cap"
        ),
      ]
      renderWith(shiftedAtCap)

      expect(scrollTopWrites).toBe(0)

      flushOneFrame()
      expect(scrollTopWrites).toBe(1)
    } finally {
      React.act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  test("reflects deletions and removals in paused scrollback without appending new messages", () => {
    let rafId = 1
    const rafQueue = new Map<number, FrameRequestCallback>()
    window.requestAnimationFrame = (cb) => {
      const id = rafId++
      rafQueue.set(id, cb)
      return id
    }
    window.cancelAnimationFrame = (id) => {
      rafQueue.delete(id)
    }

    const flushRaf = () => {
      const entries = [...rafQueue.entries()]
      rafQueue.clear()
      for (const [, cb] of entries) {
        cb(performance.now())
      }
    }

    let latestState: ReturnType<typeof useChatScroll> | null = null
    let attachedEl: HTMLDivElement | null = null

    function Probe({ timeline }: { timeline: TwitchTimelineItem[] }) {
      const scroll = useChatScroll({
        timeline,
        channelLogin: "alpha",
        layout: BASE_LAYOUT,
      })
      latestState = scroll

      return React.createElement("div", {
        ref: (node: HTMLDivElement | null) => {
          if (node && node !== attachedEl) {
            Object.defineProperty(node, "clientHeight", {
              configurable: true,
              value: 400,
            })
            Object.defineProperty(node, "clientWidth", {
              configurable: true,
              value: 320,
            })
            Object.defineProperty(node, "scrollHeight", {
              configurable: true,
              value: 2000,
            })
            node.scrollTop = 1600
            attachedEl = node
          }
          scroll.chatContainerRef.current = node
        },
        onScroll: scroll.handleChatScroll,
      })
    }

    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)

    const renderWith = (timeline: TwitchTimelineItem[]) => {
      React.act(() => {
        root.render(React.createElement(Probe, { timeline }))
      })
    }

    try {
      const m1 = makeMessage("m1", "first")
      const m2 = makeMessage("m2", "second")
      const m3 = makeMessage("m3", "third")
      renderWith([m1, m2, m3])

      for (let i = 0; i < 6; i += 1) {
        flushRaf()
      }

      attachedEl!.scrollTop = 900
      React.act(() => {
        latestState!.handleChatScroll({
          currentTarget: attachedEl!,
        } as unknown as React.UIEvent<HTMLDivElement>)
      })
      expect(latestState!.isScrollPaused).toBe(true)
      expect(latestState!.displayedTimeline.map((e) => e.message.id)).toEqual([
        "m1",
        "m2",
        "m3",
      ])

      const m2Deleted: TwitchTimelineItem =
        m2.kind === "chat"
          ? {
              ...m2,
              message: {
                ...m2.message,
                deletedAt: "2026-01-01T00:01:00.000Z",
              },
            }
          : m2
      const m4 = makeMessage("m4", "new live")
      renderWith([m1, m2Deleted, m3, m4])

      expect(latestState!.displayedTimeline.map((e) => e.message.id)).toEqual([
        "m1",
        "m2",
        "m3",
      ])
      expect(
        latestState!.displayedTimeline[1]?.kind === "chat"
          ? latestState!.displayedTimeline[1].message.deletedAt
          : null
      ).toBe("2026-01-01T00:01:00.000Z")

      renderWith([m1, m3, m4])
      expect(latestState!.displayedTimeline.map((e) => e.message.id)).toEqual([
        "m1",
        "m3",
      ])
    } finally {
      React.act(() => {
        root.unmount()
      })
      container.remove()
    }
  })
})

describe("reconcilePausedTimeline", () => {
  test("preserves cap-evicted front entries while dropping removed entries", () => {
    const m1 = makeMessage("m1")
    const m2 = makeMessage("m2")
    const m3 = makeMessage("m3")
    const m4 = makeMessage("m4")

    const paused = [m1, m2, m3]
    expect(reconcilePausedTimeline(paused, [m2, m3, m4])).toBe(paused)

    expect(
      reconcilePausedTimeline(paused, [m2, m3]).map((e) => e.message.id)
    ).toEqual(["m2", "m3"])

    expect(reconcilePausedTimeline(paused, [])).toEqual([])
  })
})

describe("pruneVirtualizerItemSizeCache", () => {
  test("skips pruning within slack and prunes evicted ids while preserving live and paused ids", () => {
    const cache = new Map<string | number, number>([
      ["old-1", 30],
      ["old-2", 32],
      ["paused-1", 40],
      ["live-1", 28],
      ["live-2", 28],
    ])
    const live = [makeMessage("live-1"), makeMessage("live-2")]
    const paused = [makeMessage("paused-1")]

    expect(pruneVirtualizerItemSizeCache(cache, live, paused, 10)).toBe(0)
    expect(cache.size).toBe(5)

    expect(pruneVirtualizerItemSizeCache(cache, live, paused, 1)).toBe(2)
    expect([...cache.keys()]).toEqual(["paused-1", "live-1", "live-2"])
  })
})
