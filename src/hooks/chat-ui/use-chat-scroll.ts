import * as React from "react"
import {
  elementScroll,
  useVirtualizer,
  type Virtualizer,
} from "@tanstack/react-virtual"

import { useResizeActivity } from "@/hooks/player/use-resize-session"
import {
  estimateTimelineItemSize,
  type ChatListLayout,
} from "@/lib/chat/presentation/message-layout"
import type { TwitchTimelineItem } from "@/lib/twitch/chat/types"

const NEAR_BOTTOM_PX = 24
const STICK_TO_END_PX = 1
const LIST_EDGE_PADDING_PX = 4
const USER_SCROLL_INTENT_PX = 2
const RESIZE_SCROLL_GUARD_MS = 400
const ITEM_SIZE_CACHE_PRUNE_SLACK = 128

export function pruneVirtualizerItemSizeCache(
  cache: Map<string | number | bigint, number>,
  live: TwitchTimelineItem[],
  paused: TwitchTimelineItem[] | null,
  slack = ITEM_SIZE_CACHE_PRUNE_SLACK
): number {
  const baseline = Math.max(live.length, paused?.length ?? 0)
  if (cache.size <= baseline + slack) {
    return 0
  }

  const activeKeys = new Set<string | number | bigint>()
  for (const entry of live) {
    activeKeys.add(entry.message.id)
  }
  if (paused) {
    for (const entry of paused) {
      activeKeys.add(entry.message.id)
    }
  }

  let pruned = 0
  for (const key of cache.keys()) {
    if (!activeKeys.has(key)) {
      cache.delete(key)
      pruned += 1
    }
  }
  return pruned
}

export type ChatScrollLayout = Omit<
  ChatListLayout,
  "viewportWidth" | "fontFamily"
>

function readChatViewport(el: HTMLElement | null) {
  if (!el) {
    return { width: 0, height: 0, fontFamily: "" }
  }

  return {
    width: el.clientWidth,
    height: el.clientHeight,
    fontFamily: getComputedStyle(el).fontFamily,
  }
}

function getDistanceFromBottom(el: HTMLElement) {
  return el.scrollHeight - el.scrollTop - el.clientHeight
}

function isVerticalScrollbarInteraction(event: PointerEvent, el: HTMLElement) {
  return event.clientX - el.getBoundingClientRect().left >= el.clientWidth
}

function measureChatItem(
  element: Element,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLDivElement, Element>
) {
  if (!entry) {
    const index = instance.indexFromElement(element)
    const cached = instance.itemSizeCache.get(
      instance.options.getItemKey(index)
    )
    if (cached !== undefined) {
      return cached
    }
  }

  return (element as HTMLElement).offsetHeight
}

function remeasureMountedItems(
  virtualizer: Virtualizer<HTMLDivElement, Element>
) {
  for (const element of [...virtualizer.elementsCache.values()]) {
    if (element.isConnected) {
      virtualizer.resizeItem(
        virtualizer.indexFromElement(element),
        (element as HTMLElement).offsetHeight
      )
    }
  }
}

export function reconcilePausedTimeline<T extends TwitchTimelineItem>(
  paused: T[],
  live: T[]
): T[] {
  if (paused.length === 0) {
    return paused
  }

  const liveById = new Map<string, T>()
  let liveHasChat = false
  for (const entry of live) {
    liveById.set(entry.message.id, entry)
    if (entry.kind === "chat" || entry.kind === "suspicious") {
      liveHasChat = true
    }
  }

  let firstOverlapPausedIndex = -1
  let pausedHasChat = false
  const pausedIds = new Set<string>()
  for (let index = 0; index < paused.length; index += 1) {
    const entry = paused[index]!
    const id = entry.message.id
    pausedIds.add(id)
    if (entry.kind === "chat" || entry.kind === "suspicious") {
      pausedHasChat = true
    }
    if (firstOverlapPausedIndex === -1 && liveById.has(id)) {
      firstOverlapPausedIndex = index
    }
  }

  if (firstOverlapPausedIndex === -1) {
    if (live.length < paused.length || (!liveHasChat && pausedHasChat)) {
      return []
    }
    return paused
  }

  let lastOverlapLiveIndex = -1
  for (let index = live.length - 1; index >= 0; index -= 1) {
    if (pausedIds.has(live[index]!.message.id)) {
      lastOverlapLiveIndex = index
      break
    }
  }
  const newTailCount =
    lastOverlapLiveIndex === -1
      ? live.length
      : live.length - 1 - lastOverlapLiveIndex
  const dropMissingPrefix = newTailCount === 0 || live.length < paused.length

  let changed = false
  const next: T[] = []

  for (let index = 0; index < paused.length; index += 1) {
    const entry = paused[index]!
    const liveEntry = liveById.get(entry.message.id)
    if (liveEntry !== undefined) {
      if (liveEntry !== entry) {
        changed = true
      }
      next.push(liveEntry)
      continue
    }

    if (index > firstOverlapPausedIndex || dropMissingPrefix) {
      changed = true
      continue
    }

    next.push(entry)
  }

  return changed ? next : paused
}

export function useChatScroll<T extends TwitchTimelineItem>({
  timeline,
  channelLogin,
  layout,
  isActive = true,
}: {
  timeline: T[]
  channelLogin: string
  layout: ChatScrollLayout
  isActive?: boolean
}) {
  const resizeActive = useResizeActivity()
  const chatContainerRef = React.useRef<HTMLDivElement>(null)
  const resizeDirtyRef = React.useRef(false)
  const wasActiveRef = React.useRef(isActive)
  const isProgrammaticScrollRef = React.useRef(false)
  const ignoreScrollRef = React.useRef(false)
  const isPinnedRef = React.useRef(true)
  const isResumeScrollRef = React.useRef(false)
  const isScrollPausedRef = React.useRef(false)
  const programmaticScrollClearRef = React.useRef<number | null>(null)
  const ignoreScrollClearRef = React.useRef<number | null>(null)
  const pinnedScrollRafRef = React.useRef<number | null>(null)
  const pendingPinnedScrollBehaviorRef = React.useRef<ScrollBehavior | null>(
    null
  )
  const pinnedScrollNeedsSettleRef = React.useRef(false)
  const pinnedScrollSettleRafRef = React.useRef<number | null>(null)
  const timelineRef = React.useRef(timeline)
  const pendingScrollBehaviorRef = React.useRef<ScrollBehavior | null>(null)
  const listPaddingStartRef = React.useRef(LIST_EDGE_PADDING_PX)
  const lastScrollTopRef = React.useRef(0)
  const lastClientHeightRef = React.useRef(0)
  const resizeScrollGuardUntilRef = React.useRef(0)
  const touchStartYRef = React.useRef<number | null>(null)
  const userPauseIntentRef = React.useRef(false)
  const pendingJumpMessageIdRef = React.useRef<string | null>(null)
  const [jumpRequestCount, setJumpRequestCount] = React.useState(0)
  const [isScrollPaused, setIsScrollPaused] = React.useState(false)
  const [isResuming, setIsResuming] = React.useState(false)
  const [pausedTimeline, setPausedTimeline] = React.useState<T[] | null>(null)
  const [pausedForChannel, setPausedForChannel] = React.useState(channelLogin)
  const [listPaddingStart, setListPaddingStart] =
    React.useState(LIST_EDGE_PADDING_PX)
  const [viewportWidth, setViewportWidth] = React.useState(0)
  const [viewportHeight, setViewportHeight] = React.useState(0)
  const [fontFamily, setFontFamily] = React.useState("")

  const listLayout = React.useMemo<ChatListLayout>(
    () => ({
      ...layout,
      viewportWidth,
      fontFamily,
    }),
    [fontFamily, layout, viewportWidth]
  )
  const listLayoutRef = React.useRef(listLayout)
  listLayoutRef.current = listLayout

  if (pausedForChannel !== channelLogin) {
    setPausedForChannel(channelLogin)
    setIsScrollPaused(false)
    setIsResuming(false)
    setPausedTimeline(null)
    isPinnedRef.current = true
    isResumeScrollRef.current = false
    isScrollPausedRef.current = false
    userPauseIntentRef.current = false
    pendingScrollBehaviorRef.current = "auto"
    pendingJumpMessageIdRef.current = null
    listPaddingStartRef.current = LIST_EDGE_PADDING_PX
    setListPaddingStart(LIST_EDGE_PADDING_PX)
  }

  React.useLayoutEffect(() => {
    timelineRef.current = timeline
  }, [timeline])

  React.useLayoutEffect(() => {
    isScrollPausedRef.current = isScrollPaused
  }, [isScrollPaused])

  React.useLayoutEffect(() => {
    listPaddingStartRef.current = listPaddingStart
  }, [listPaddingStart])

  const reconciledPausedTimeline =
    isScrollPaused &&
    pausedTimeline !== null &&
    pausedForChannel === channelLogin
      ? reconcilePausedTimeline(pausedTimeline, timeline)
      : pausedTimeline

  if (
    isScrollPaused &&
    pausedTimeline !== null &&
    pausedForChannel === channelLogin &&
    reconciledPausedTimeline !== pausedTimeline
  ) {
    setPausedTimeline(reconciledPausedTimeline)
  }

  const displayedTimeline =
    isScrollPaused &&
    reconciledPausedTimeline !== null &&
    pausedForChannel === channelLogin
      ? reconciledPausedTimeline
      : timeline
  const hasDisplayedTimeline = displayedTimeline.length > 0
  const displayedTimelineRef = React.useRef(displayedTimeline)
  displayedTimelineRef.current = displayedTimeline

  const clearProgrammaticScroll = React.useCallback(() => {
    if (programmaticScrollClearRef.current !== null) {
      window.clearTimeout(programmaticScrollClearRef.current)
      programmaticScrollClearRef.current = null
    }
  }, [])

  const clearIgnoreScroll = React.useCallback(() => {
    if (ignoreScrollClearRef.current !== null) {
      window.cancelAnimationFrame(ignoreScrollClearRef.current)
      ignoreScrollClearRef.current = null
    }
  }, [])

  const clearPinnedScroll = React.useCallback(() => {
    if (pinnedScrollRafRef.current !== null) {
      window.cancelAnimationFrame(pinnedScrollRafRef.current)
      pinnedScrollRafRef.current = null
    }
    pendingPinnedScrollBehaviorRef.current = null
    pinnedScrollNeedsSettleRef.current = false
  }, [])

  const clearPinnedScrollSettle = React.useCallback(() => {
    if (pinnedScrollSettleRafRef.current !== null) {
      window.cancelAnimationFrame(pinnedScrollSettleRafRef.current)
      pinnedScrollSettleRafRef.current = null
    }
  }, [])

  const beginIgnoreScroll = React.useCallback(() => {
    clearIgnoreScroll()
    ignoreScrollRef.current = true
    ignoreScrollClearRef.current = window.requestAnimationFrame(() => {
      ignoreScrollClearRef.current = window.requestAnimationFrame(() => {
        ignoreScrollRef.current = false
        ignoreScrollClearRef.current = null
      })
    })
  }, [clearIgnoreScroll])

  const markProgrammaticScroll = React.useCallback(
    (behavior: ScrollBehavior = "auto") => {
      clearProgrammaticScroll()
      beginIgnoreScroll()
      isProgrammaticScrollRef.current = true

      if (behavior === "smooth" || isResumeScrollRef.current) {
        programmaticScrollClearRef.current = window.setTimeout(() => {
          isProgrammaticScrollRef.current = false
          programmaticScrollClearRef.current = null
        }, 400)
        return
      }

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          isProgrammaticScrollRef.current = false
        })
      })
    },
    [beginIgnoreScroll, clearProgrammaticScroll]
  )

  const pauseForUserScroll = React.useCallback(() => {
    clearPinnedScroll()
    clearPinnedScrollSettle()

    if (isResumeScrollRef.current) {
      isResumeScrollRef.current = false
      isProgrammaticScrollRef.current = false
      clearProgrammaticScroll()
      setIsResuming(false)
    }

    isPinnedRef.current = false

    if (isScrollPausedRef.current) {
      return
    }

    isScrollPausedRef.current = true
    setIsScrollPaused(true)
    setPausedTimeline((current) => current ?? timelineRef.current)
  }, [clearPinnedScroll, clearPinnedScrollSettle, clearProgrammaticScroll])

  const scrollToFn = React.useCallback(
    (
      offset: number,
      options: { adjustments?: number; behavior?: ScrollBehavior },
      instance: Virtualizer<HTMLDivElement, Element>
    ) => {
      markProgrammaticScroll(options.behavior === "smooth" ? "smooth" : "auto")
      elementScroll(offset, options, instance)
    },
    [markProgrammaticScroll]
  )

  const getItemKey = React.useCallback((index: number) => {
    return displayedTimelineRef.current[index]?.message.id ?? index
  }, [])

  const estimateSize = React.useCallback(
    (index: number) =>
      estimateTimelineItemSize(
        displayedTimelineRef.current[index],
        listLayoutRef.current
      ),
    []
  )

  /* React will skip memoizing this hook because of the useVirtualizer hook */
  /* eslint-disable-next-line react-hooks/incompatible-library */
  const virtualizer = useVirtualizer({
    count: displayedTimeline.length,
    getScrollElement: () => chatContainerRef.current,
    estimateSize,
    getItemKey,
    scrollToFn,
    measureElement: measureChatItem,
    anchorTo: isScrollPaused ? "start" : "end",
    followOnAppend: !isScrollPaused,
    scrollEndThreshold: STICK_TO_END_PX,
    overscan: 8,
    paddingStart: listPaddingStart,
    paddingEnd: LIST_EDGE_PADDING_PX,
    enabled: hasDisplayedTimeline,
    useFlushSync: false,
  })

  const scrollToEnd = React.useCallback(
    (behavior: ScrollBehavior = "auto") => {
      isPinnedRef.current = true
      markProgrammaticScroll(behavior)
      virtualizer.scrollToEnd({ behavior })
    },
    [markProgrammaticScroll, virtualizer]
  )

  const schedulePinnedScrollSettle = React.useCallback(() => {
    clearPinnedScrollSettle()
    pinnedScrollSettleRafRef.current = window.requestAnimationFrame(() => {
      pinnedScrollSettleRafRef.current = window.requestAnimationFrame(() => {
        pinnedScrollSettleRafRef.current = null
        if (
          !isPinnedRef.current ||
          isResumeScrollRef.current ||
          isScrollPausedRef.current
        ) {
          return
        }
        scrollToEnd("auto")
      })
    })
  }, [clearPinnedScrollSettle, scrollToEnd])

  const schedulePinnedScroll = React.useCallback(
    (behavior: ScrollBehavior = "auto", settle = behavior === "auto") => {
      clearPinnedScrollSettle()

      if (
        pendingPinnedScrollBehaviorRef.current === null ||
        behavior === "auto"
      ) {
        pendingPinnedScrollBehaviorRef.current = behavior
      }
      if (settle) {
        pinnedScrollNeedsSettleRef.current = true
      }

      if (pinnedScrollRafRef.current !== null) {
        return
      }

      pinnedScrollRafRef.current = window.requestAnimationFrame(() => {
        pinnedScrollRafRef.current = null
        const resolvedBehavior =
          pendingPinnedScrollBehaviorRef.current ?? "auto"
        const shouldSettle = pinnedScrollNeedsSettleRef.current
        pendingPinnedScrollBehaviorRef.current = null
        pinnedScrollNeedsSettleRef.current = false

        if (
          !isPinnedRef.current ||
          isScrollPausedRef.current ||
          displayedTimelineRef.current.length === 0
        ) {
          return
        }

        scrollToEnd(resolvedBehavior)
        if (shouldSettle && resolvedBehavior === "auto") {
          schedulePinnedScrollSettle()
        }
      })
    },
    [clearPinnedScrollSettle, schedulePinnedScrollSettle, scrollToEnd]
  )

  const syncListPadding = React.useCallback(() => {
    const chatContainer = chatContainerRef.current
    const currentTimeline = displayedTimelineRef.current
    if (!chatContainer || currentTimeline.length === 0) {
      return false
    }

    const contentSize = Math.max(
      0,
      virtualizer.getTotalSize() - listPaddingStartRef.current
    )
    const nextPaddingStart = Math.max(
      LIST_EDGE_PADDING_PX,
      chatContainer.clientHeight - contentSize
    )

    if (nextPaddingStart === listPaddingStartRef.current) {
      return false
    }

    listPaddingStartRef.current = nextPaddingStart
    setListPaddingStart(nextPaddingStart)
    return true
  }, [virtualizer])

  const finishResumeScroll = React.useCallback(() => {
    if (!isScrollPausedRef.current) {
      return
    }

    isResumeScrollRef.current = true
    isPinnedRef.current = true
    userPauseIntentRef.current = false
    isScrollPausedRef.current = false
    pendingScrollBehaviorRef.current = "auto"
    setIsResuming(false)
    setIsScrollPaused(false)
    setPausedTimeline(null)
  }, [])

  const stickToBottomIfPinned = React.useCallback(() => {
    if (!isPinnedRef.current || isResumeScrollRef.current) {
      return
    }

    if (isScrollPausedRef.current) {
      userPauseIntentRef.current = false
      isScrollPausedRef.current = false
      setIsScrollPaused(false)
      setPausedTimeline(null)
    }

    schedulePinnedScroll("auto", true)
  }, [schedulePinnedScroll])

  const stickToBottomIfPinnedRef = React.useRef(stickToBottomIfPinned)
  React.useLayoutEffect(() => {
    stickToBottomIfPinnedRef.current = stickToBottomIfPinned
  }, [stickToBottomIfPinned])

  const notifyComposerResize = React.useCallback(() => {
    stickToBottomIfPinnedRef.current()
  }, [])

  React.useEffect(() => {
    return () => {
      clearProgrammaticScroll()
      clearIgnoreScroll()
      clearPinnedScroll()
      clearPinnedScrollSettle()
    }
  }, [
    clearIgnoreScroll,
    clearPinnedScroll,
    clearPinnedScrollSettle,
    clearProgrammaticScroll,
  ])

  const resumeScroll = React.useCallback(
    (behavior: ScrollBehavior = "smooth") => {
      if (isResumeScrollRef.current || !isScrollPausedRef.current) {
        return
      }

      const chatContainer = chatContainerRef.current
      const alreadyAtPausedEnd =
        chatContainer !== null &&
        getDistanceFromBottom(chatContainer) <= NEAR_BOTTOM_PX

      if (behavior === "auto" || alreadyAtPausedEnd) {
        finishResumeScroll()
        return
      }

      isResumeScrollRef.current = true
      setIsResuming(true)
      markProgrammaticScroll(behavior)
      virtualizer.scrollToEnd({ behavior })
    },
    [finishResumeScroll, markProgrammaticScroll, virtualizer]
  )

  const jumpToMessage = React.useCallback(
    (messageId: string) => {
      const snapshot = timelineRef.current
      if (!snapshot.some((entry) => entry.message.id === messageId)) {
        return false
      }

      clearPinnedScroll()
      clearPinnedScrollSettle()
      if (isResumeScrollRef.current) {
        isResumeScrollRef.current = false
        isProgrammaticScrollRef.current = false
        clearProgrammaticScroll()
        setIsResuming(false)
      }

      isPinnedRef.current = false
      userPauseIntentRef.current = true
      isScrollPausedRef.current = true
      pendingJumpMessageIdRef.current = messageId
      setIsScrollPaused(true)
      setPausedTimeline(snapshot)
      setJumpRequestCount((count) => count + 1)
      return true
    },
    [clearPinnedScroll, clearPinnedScrollSettle, clearProgrammaticScroll]
  )

  React.useLayoutEffect(() => {
    const messageId = pendingJumpMessageIdRef.current
    if (messageId === null || jumpRequestCount === 0) {
      return
    }

    pendingJumpMessageIdRef.current = null
    const index = displayedTimeline.findIndex(
      (entry) => entry.message.id === messageId
    )
    if (index === -1) {
      return
    }

    virtualizer.scrollToIndex(index, { align: "center" })
  }, [displayedTimeline, jumpRequestCount, virtualizer])

  const handleChatScroll = React.useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const chatContainer = event.currentTarget
      const scrollTop = chatContainer.scrollTop
      const scrollingUp = scrollTop < lastScrollTopRef.current
      lastScrollTopRef.current = scrollTop

      const clientHeight = chatContainer.clientHeight
      const viewportResized =
        clientHeight !== lastClientHeightRef.current ||
        performance.now() < resizeScrollGuardUntilRef.current
      lastClientHeightRef.current = clientHeight

      const distanceFromBottom = getDistanceFromBottom(chatContainer)
      const isNearBottom = distanceFromBottom <= NEAR_BOTTOM_PX

      if (isResumeScrollRef.current) {
        if (isNearBottom) {
          if (isScrollPausedRef.current) {
            finishResumeScroll()
          } else {
            isResumeScrollRef.current = false
            isPinnedRef.current = true
          }
        }

        return
      }

      if (isProgrammaticScrollRef.current || ignoreScrollRef.current) {
        return
      }

      if (isNearBottom) {
        if (isScrollPausedRef.current) {
          if (!scrollingUp) {
            userPauseIntentRef.current = false
            isPinnedRef.current = true
            isScrollPausedRef.current = false
            setIsScrollPaused(false)
            setPausedTimeline(null)
          }
          return
        }

        if (!viewportResized && scrollingUp && userPauseIntentRef.current) {
          pauseForUserScroll()
          return
        }

        isPinnedRef.current = true
        return
      }

      if (viewportResized) {
        return
      }

      pauseForUserScroll()
    },
    [finishResumeScroll, pauseForUserScroll]
  )

  React.useEffect(() => {
    const chatContainer = chatContainerRef.current
    if (!chatContainer) {
      return
    }

    const cancelResumeScroll = () => {
      if (!isResumeScrollRef.current) {
        return
      }

      isResumeScrollRef.current = false
      isPinnedRef.current = false
      isProgrammaticScrollRef.current = false
      clearProgrammaticScroll()
      setIsResuming(false)
    }

    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {
        userPauseIntentRef.current = true
        pauseForUserScroll()
        return
      }

      cancelResumeScroll()

      if (
        isScrollPausedRef.current &&
        !isResumeScrollRef.current &&
        getDistanceFromBottom(chatContainer) <= NEAR_BOTTOM_PX
      ) {
        resumeScroll("auto")
      }
    }

    const onTouchStart = (event: TouchEvent) => {
      touchStartYRef.current = event.touches[0]?.clientY ?? null
    }

    const onTouchMove = (event: TouchEvent) => {
      const startY = touchStartYRef.current
      const currentY = event.touches[0]?.clientY
      if (
        startY != null &&
        currentY != null &&
        currentY - startY > USER_SCROLL_INTENT_PX
      ) {
        userPauseIntentRef.current = true
        pauseForUserScroll()
        return
      }

      cancelResumeScroll()
    }

    const onPointerDown = (event: PointerEvent) => {
      if (!isVerticalScrollbarInteraction(event, chatContainer)) {
        return
      }

      userPauseIntentRef.current = true
      pauseForUserScroll()
    }

    const onScrollEnd = () => {
      if (!isResumeScrollRef.current) {
        return
      }

      if (getDistanceFromBottom(chatContainer) > NEAR_BOTTOM_PX) {
        return
      }

      if (isScrollPausedRef.current) {
        finishResumeScroll()
        return
      }

      isResumeScrollRef.current = false
      isPinnedRef.current = true
    }

    chatContainer.addEventListener("wheel", onWheel, { passive: true })
    chatContainer.addEventListener("touchstart", onTouchStart, {
      passive: true,
    })
    chatContainer.addEventListener("touchmove", onTouchMove, {
      passive: true,
    })
    chatContainer.addEventListener("pointerdown", onPointerDown)
    chatContainer.addEventListener("scrollend", onScrollEnd)

    return () => {
      chatContainer.removeEventListener("wheel", onWheel)
      chatContainer.removeEventListener("touchstart", onTouchStart)
      chatContainer.removeEventListener("touchmove", onTouchMove)
      chatContainer.removeEventListener("pointerdown", onPointerDown)
      chatContainer.removeEventListener("scrollend", onScrollEnd)
    }
  }, [
    clearProgrammaticScroll,
    finishResumeScroll,
    hasDisplayedTimeline,
    pauseForUserScroll,
    resumeScroll,
  ])

  const timelineScrollKey = React.useMemo(() => {
    if (timeline.length === 0) {
      return "empty"
    }

    const lastEntry = timeline[timeline.length - 1]
    return `${timeline.length}:${lastEntry.message.id}`
  }, [timeline])

  React.useLayoutEffect(() => {
    if (isScrollPaused || !isPinnedRef.current || !hasDisplayedTimeline) {
      return
    }

    syncListPadding()

    const behavior = pendingScrollBehaviorRef.current ?? "auto"
    pendingScrollBehaviorRef.current = null
    schedulePinnedScroll(behavior, behavior === "auto")
  }, [
    hasDisplayedTimeline,
    isScrollPaused,
    schedulePinnedScroll,
    syncListPadding,
    timelineScrollKey,
  ])

  const totalSize = virtualizer.getTotalSize()

  React.useLayoutEffect(() => {
    if (isScrollPaused || !hasDisplayedTimeline) {
      return
    }

    syncListPadding()
    stickToBottomIfPinned()
  }, [
    hasDisplayedTimeline,
    isScrollPaused,
    listPaddingStart,
    stickToBottomIfPinned,
    syncListPadding,
    totalSize,
  ])

  React.useLayoutEffect(() => {
    const viewport = readChatViewport(chatContainerRef.current)
    lastClientHeightRef.current = viewport.height
    setViewportWidth((current) =>
      current === viewport.width ? current : viewport.width
    )
    setViewportHeight((current) =>
      current === viewport.height ? current : viewport.height
    )
    setFontFamily((current) =>
      current === viewport.fontFamily ? current : viewport.fontFamily
    )
  }, [hasDisplayedTimeline])

  React.useLayoutEffect(() => {
    const animationFrame = window.requestAnimationFrame(() => {
      remeasureMountedItems(virtualizer)
    })

    return () => {
      window.cancelAnimationFrame(animationFrame)
    }
  }, [
    layout.messageSeparators,
    layout.metrics.emoteSizePx,
    layout.metrics.fontSizePx,
    layout.metrics.lineHeightPx,
    layout.metrics.rowPaddingY,
    layout.gifAppearance,
    layout.metrics.gifMaxHeightPx,
    layout.showTwitchBadges,
    layout.timestampFormat,
    viewportHeight,
    viewportWidth,
    virtualizer,
  ])

  React.useLayoutEffect(() => {
    if (resizeActive || !resizeDirtyRef.current) {
      return
    }

    resizeDirtyRef.current = false
    const viewport = readChatViewport(chatContainerRef.current)
    setViewportWidth((current) =>
      current === viewport.width ? current : viewport.width
    )
    setViewportHeight((current) =>
      current === viewport.height ? current : viewport.height
    )
    setFontFamily((current) =>
      current === viewport.fontFamily ? current : viewport.fontFamily
    )

    const animationFrame = window.requestAnimationFrame(() => {
      syncListPadding()
      stickToBottomIfPinned()
    })
    return () => window.cancelAnimationFrame(animationFrame)
  }, [resizeActive, stickToBottomIfPinned, syncListPadding])

  React.useLayoutEffect(() => {
    const wasActive = wasActiveRef.current
    wasActiveRef.current = isActive
    if (!isActive || wasActive) {
      return
    }

    if (resizeDirtyRef.current) {
      resizeDirtyRef.current = false
      const viewport = readChatViewport(chatContainerRef.current)
      setViewportWidth((current) =>
        current === viewport.width ? current : viewport.width
      )
      setViewportHeight((current) =>
        current === viewport.height ? current : viewport.height
      )
      setFontFamily((current) =>
        current === viewport.fontFamily ? current : viewport.fontFamily
      )
    }

    if (!isScrollPausedRef.current && displayedTimelineRef.current.length > 0) {
      syncListPadding()
      stickToBottomIfPinned()
    }

    const animationFrame = window.requestAnimationFrame(() => {
      remeasureMountedItems(virtualizer)
      if (
        !isScrollPausedRef.current &&
        displayedTimelineRef.current.length > 0
      ) {
        syncListPadding()
        stickToBottomIfPinned()
      }
    })

    return () => {
      window.cancelAnimationFrame(animationFrame)
    }
  }, [isActive, stickToBottomIfPinned, syncListPadding, virtualizer])

  React.useEffect(() => {
    if (!isActive) {
      return
    }

    let animationFrame: number | null = null
    const handleVisibilityChange = () => {
      if (document.visibilityState !== "visible") {
        return
      }

      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame)
      }
      animationFrame = window.requestAnimationFrame(() => {
        animationFrame = null
        remeasureMountedItems(virtualizer)
        syncListPadding()
        stickToBottomIfPinned()
      })
    }

    document.addEventListener("visibilitychange", handleVisibilityChange)

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange)
      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame)
      }
    }
  }, [isActive, stickToBottomIfPinned, syncListPadding, virtualizer])

  const onChatContainerResize = React.useEffectEvent(
    (chatContainer: HTMLDivElement) => {
      resizeScrollGuardUntilRef.current =
        performance.now() + RESIZE_SCROLL_GUARD_MS

      if (!isScrollPausedRef.current) {
        userPauseIntentRef.current = false
      }

      if (!isActive || resizeActive) {
        resizeDirtyRef.current = true
        return
      }

      const viewport = readChatViewport(chatContainer)
      setViewportWidth((current) =>
        current === viewport.width ? current : viewport.width
      )
      setViewportHeight((current) =>
        current === viewport.height ? current : viewport.height
      )
      setFontFamily((current) =>
        current === viewport.fontFamily ? current : viewport.fontFamily
      )
      syncListPadding()
      stickToBottomIfPinned()
    }
  )

  React.useLayoutEffect(() => {
    const chatContainer = chatContainerRef.current
    if (
      !hasDisplayedTimeline ||
      !chatContainer ||
      typeof ResizeObserver === "undefined"
    ) {
      return
    }

    let lastWidth = chatContainer.clientWidth
    let lastHeight = chatContainer.clientHeight

    const observer = new ResizeObserver(() => {
      const nextWidth = chatContainer.clientWidth
      const nextHeight = chatContainer.clientHeight
      if (nextWidth === lastWidth && nextHeight === lastHeight) {
        return
      }
      lastWidth = nextWidth
      lastHeight = nextHeight
      onChatContainerResize(chatContainer)
    })

    observer.observe(chatContainer)

    return () => {
      observer.disconnect()
    }
  }, [hasDisplayedTimeline])

  React.useEffect(() => {
    virtualizer.itemSizeCache.clear()
  }, [channelLogin, virtualizer])

  React.useEffect(() => {
    pruneVirtualizerItemSizeCache(
      virtualizer.itemSizeCache,
      timelineRef.current,
      isScrollPausedRef.current ? displayedTimelineRef.current : null
    )
  }, [timelineScrollKey, virtualizer])

  return {
    chatContainerRef,
    displayedTimeline,
    virtualizer,
    isScrollPaused: isScrollPaused && !isResuming,
    handleChatScroll,
    resumeScroll,
    jumpToMessage,
    notifyComposerResize,
  }
}
