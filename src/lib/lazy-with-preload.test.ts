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

  test("exposes the loaded value synchronously once preloaded", async () => {
    const { preload, getLoaded } = createPreloader(async () => "module")

    expect(getLoaded()).toBeNull()
    await preload()
    expect(getLoaded()).toEqual({ value: "module" })
  })

  test("swallows preload failures and retries on the next request", async () => {
    let calls = 0
    const { loadOnce, preload, getLoaded } = createPreloader(async () => {
      calls += 1
      if (calls === 1) {
        throw new Error("chunk failed")
      }
      return "module"
    })

    await expect(preload()).resolves.toBeUndefined()
    expect(getLoaded()).toBeNull()
    expect(await loadOnce()).toBe("module")
    expect(calls).toBe(2)
  })
})
