export type VisibilityPollerOptions = {
  intervalMs: number
  hiddenIntervalMs?: number | null
  jitterRatio?: number
  minVisibleRefreshGapMs?: number
  run: (signal: AbortSignal) => Promise<void>
  now?: () => number
  random?: () => number
  isHidden?: () => boolean
}

export function createVisibilityPoller({
  intervalMs,
  hiddenIntervalMs = null,
  jitterRatio = 0.15,
  minVisibleRefreshGapMs = 5_000,
  run,
  now = () => Date.now(),
  random = Math.random,
  isHidden = () =>
    typeof document !== "undefined" && document.visibilityState === "hidden",
}: VisibilityPollerOptions) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let activeAbort: AbortController | null = null
  let stopped = false
  let running = false
  let lastRunAt = 0

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const nextDelayMs = (baseMs: number) => {
    const spread = (Math.max(0, Math.min(1, random())) * 2 - 1) * jitterRatio
    return Math.max(100, Math.round(baseMs * (1 + spread)))
  }

  const scheduleNext = () => {
    clearTimer()
    if (stopped || running) {
      return
    }
    const hidden = isHidden()
    if (hidden && hiddenIntervalMs === null) {
      return
    }
    const baseMs = hidden ? hiddenIntervalMs! : intervalMs
    timer = setTimeout(() => {
      timer = null
      trigger()
    }, nextDelayMs(baseMs))
  }

  const trigger = () => {
    if (stopped) {
      return
    }
    clearTimer()
    if (activeAbort) {
      activeAbort.abort()
    }
    const controller = new AbortController()
    activeAbort = controller
    running = true
    lastRunAt = now()

    void run(controller.signal).finally(() => {
      if (activeAbort === controller) {
        activeAbort = null
        running = false
      }
      scheduleNext()
    })
  }

  const handleVisibilityChange = () => {
    if (stopped) {
      return
    }
    if (isHidden()) {
      if (hiddenIntervalMs === null) {
        clearTimer()
      } else if (!running) {
        scheduleNext()
      }
      return
    }

    if (lastRunAt === 0 || now() - lastRunAt >= minVisibleRefreshGapMs) {
      trigger()
    } else if (!running) {
      scheduleNext()
    }
  }

  return {
    start() {
      stopped = false
      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", handleVisibilityChange)
      }
      if (!isHidden() || hiddenIntervalMs !== null) {
        trigger()
      }
    },
    stop() {
      stopped = true
      running = false
      clearTimer()
      if (activeAbort) {
        activeAbort.abort()
        activeAbort = null
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange)
      }
    },
  }
}
