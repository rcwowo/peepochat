import { describe, expect, test } from "bun:test"

import { safeStorage } from "@/lib/peepochat/safe-storage"

function throwingStorage(): Storage {
  return {
    get length(): number {
      throw new DOMException("Blocked", "SecurityError")
    },
    clear() {
      throw new DOMException("Blocked", "SecurityError")
    },
    getItem() {
      throw new DOMException("Blocked", "SecurityError")
    },
    key() {
      throw new DOMException("Blocked", "SecurityError")
    },
    removeItem() {
      throw new DOMException("Blocked", "SecurityError")
    },
    setItem() {
      throw new DOMException("Quota exceeded", "QuotaExceededError")
    },
  }
}

describe("safeStorage", () => {
  test("reads, writes, lists, and removes values normally", () => {
    expect(safeStorage.set("safe::a", "1")).toBe(true)
    expect(safeStorage.set("safe::b", "2")).toBe(true)
    expect(safeStorage.get("safe::a")).toEqual({ ok: true, value: "1" })
    expect(safeStorage.keys("safe::").sort()).toEqual(["safe::a", "safe::b"])
    expect(safeStorage.remove("safe::a")).toBe(true)
    expect(safeStorage.get("safe::a")).toEqual({ ok: true, value: null })
  })

  test("returns failure results without throwing when storage throws", () => {
    const broken = throwingStorage()
    expect(safeStorage.get("k", broken)).toEqual({ ok: false, value: null })
    expect(safeStorage.set("k", "v", broken)).toBe(false)
    expect(safeStorage.remove("k", broken)).toBe(false)
    expect(safeStorage.keys("k", broken)).toEqual([])
  })

  test("returns failure results when storage is unavailable", () => {
    expect(safeStorage.get("k", null)).toEqual({ ok: false, value: null })
    expect(safeStorage.set("k", "v", null)).toBe(false)
    expect(safeStorage.remove("k", null)).toBe(false)
    expect(safeStorage.keys("k", null)).toEqual([])
  })
})
