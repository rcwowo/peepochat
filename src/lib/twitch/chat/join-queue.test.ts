import { describe, expect, test } from "bun:test"

import { IrcJoinQueue } from "@/lib/twitch/chat/join-queue"

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe("IrcJoinQueue", () => {
  test("dispatches up to capacity immediately and paces overflow until window expires", async () => {
    const dispatched: string[] = []
    const queue = new IrcJoinQueue({
      capacity: 3,
      windowMs: 40,
      onDispatch: (channel) => dispatched.push(channel),
    })

    for (const channel of ["c1", "c2", "c3", "c4", "c5"]) {
      queue.enqueue(channel)
    }

    expect(dispatched).toEqual(["c1", "c2", "c3"])
    expect(queue.size).toBe(2)
    expect(queue.has("c4")).toBe(true)

    await wait(55)

    expect(dispatched).toEqual(["c1", "c2", "c3", "c4", "c5"])
    expect(queue.size).toBe(0)
  })

  test("deduplicates queued channels and removes cancelled ones before dispatch", async () => {
    const dispatched: string[] = []
    const queue = new IrcJoinQueue({
      capacity: 2,
      windowMs: 40,
      onDispatch: (channel) => dispatched.push(channel),
    })

    queue.enqueue("a")
    queue.enqueue("b")
    queue.enqueue("c")
    queue.enqueue("c")
    queue.enqueue("d")

    expect(dispatched).toEqual(["a", "b"])
    expect(queue.size).toBe(2)

    expect(queue.remove("c")).toBe(true)
    expect(queue.has("c")).toBe(false)

    await wait(55)

    expect(dispatched).toEqual(["a", "b", "d"])
    queue.clear()
  })
})
