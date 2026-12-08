import { describe, expect, test } from "bun:test"

import { TtsIngestQueue } from "@/lib/tts/ingest-queue"

describe("TtsIngestQueue", () => {
  test("drops oldest regular messages in big-chat mode while keeping commands", async () => {
    const processed: string[] = []
    let releaseFirst!: () => void

    const queue = new TtsIngestQueue<string>(async (item) => {
      processed.push(item)
      if (item === "m1") {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
      }
    })

    queue.enqueue("m1", { isCommand: false, mode: "big-chat", maxPending: 2 })
    queue.enqueue("m2", { isCommand: false, mode: "big-chat", maxPending: 2 })
    queue.enqueue("cmd1", { isCommand: true, mode: "big-chat", maxPending: 2 })
    queue.enqueue("m3", { isCommand: false, mode: "big-chat", maxPending: 2 })
    queue.enqueue("m4", { isCommand: false, mode: "big-chat", maxPending: 2 })

    expect(queue.size).toBe(3)

    releaseFirst()
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(processed).toEqual(["m1", "cmd1", "m3", "m4"])
  })

  test("skips new regular messages beyond limit in small-chat mode", async () => {
    const processed: string[] = []
    let releaseFirst!: () => void

    const queue = new TtsIngestQueue<string>(async (item) => {
      processed.push(item)
      if (item === "m1") {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
      }
    })

    expect(
      queue.enqueue("m1", {
        isCommand: false,
        mode: "small-chat",
        maxPending: 2,
      })
    ).toBe(true)
    expect(
      queue.enqueue("m2", {
        isCommand: false,
        mode: "small-chat",
        maxPending: 2,
      })
    ).toBe(true)
    expect(
      queue.enqueue("m3", {
        isCommand: false,
        mode: "small-chat",
        maxPending: 2,
      })
    ).toBe(true)
    expect(
      queue.enqueue("m4", {
        isCommand: false,
        mode: "small-chat",
        maxPending: 2,
      })
    ).toBe(false)

    releaseFirst()
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(processed).toEqual(["m1", "m2", "m3"])
  })
})
