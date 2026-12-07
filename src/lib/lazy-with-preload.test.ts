import { describe, expect, test } from "bun:test"

import { createPreloader } from "@/lib/lazy-with-preload"

describe("createPreloader", () => {
  test("loads once across preloads and the lazy loader", async () => {
    let calls = 0
    const { loadOnce, preload } = createPreloader(async () => {
      calls += 1
      return "module"
    })

    await preload()
    await preload()
    expect(await loadOnce()).toBe("module")
    expect(calls).toBe(1)
  })

  test("swallows preload failures and retries on the next request", async () => {
    let calls = 0
    const { loadOnce, preload } = createPreloader(async () => {
      calls += 1
      if (calls === 1) {
        throw new Error("chunk failed")
      }
      return "module"
    })

    await expect(preload()).resolves.toBeUndefined()
    expect(await loadOnce()).toBe("module")
    expect(calls).toBe(2)
  })
})
