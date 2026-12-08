import { describe, expect, test } from "bun:test"

import { createVisibilityPoller } from "@/lib/net/visibility-poller"

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe("createVisibilityPoller", () => {
  test("pauses while hidden, refreshes when becoming visible, and aborts on stop", async () => {
    let hidden = false
    let fakeNow = 10_000
    let runCount = 0
    const signals: AbortSignal[] = []
    let holdFirstRun!: () => void

    const poller = createVisibilityPoller({
      intervalMs: 100,
      minVisibleRefreshGapMs: 5_000,
      isHidden: () => hidden,
      now: () => fakeNow,
      random: () => 0.5,
      run: (signal) => {
        runCount += 1
        signals.push(signal)
        if (runCount === 1) {
          return new Promise<void>((resolve) => {
            holdFirstRun = resolve
          })
        }
        return Promise.resolve()
      },
    })

    poller.start()
    expect(runCount).toBe(1)
    expect(signals[0]?.aborted).toBe(false)

    hidden = true
    document.dispatchEvent(new Event("visibilitychange"))
    holdFirstRun()
    await wait(130)
    expect(runCount).toBe(1)

    hidden = false
    fakeNow += 6_000
    document.dispatchEvent(new Event("visibilitychange"))
    expect(runCount).toBe(2)

    poller.stop()
    await wait(130)
    expect(runCount).toBe(2)
  })

  test("aborts an in-flight request when stopped", () => {
    let capturedSignal: AbortSignal | null = null
    const poller = createVisibilityPoller({
      intervalMs: 1_000,
      isHidden: () => false,
      run: (signal) => {
        capturedSignal = signal
        return new Promise<void>(() => {})
      },
    })

    poller.start()
    expect(capturedSignal!.aborted).toBe(false)
    poller.stop()
    expect(capturedSignal!.aborted).toBe(true)
  })
})
