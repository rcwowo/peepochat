import { describe, expect, test } from "bun:test"

import { applyRoomUpdate } from "@/hooks/twitch/chat/use-room-store"
import { createEmptyRoom } from "@/lib/twitch/chat/timeline"

describe("applyRoomUpdate", () => {
  test("does not recreate a removed room when createIfMissing is false", () => {
    const initial = { alpha: createEmptyRoom("alpha") }

    const next = applyRoomUpdate(
      initial,
      "beta",
      (room) => ({ ...room, joined: false, joining: false }),
      { createIfMissing: false }
    )

    expect(next).toBe(initial)
    expect("beta" in next).toBe(false)
  })

  test("updates an existing room when createIfMissing is false", () => {
    const initial = {
      alpha: { ...createEmptyRoom("alpha"), joined: true, joining: false },
    }

    const next = applyRoomUpdate(
      initial,
      "alpha",
      (room) => ({ ...room, joined: false, joining: false }),
      { createIfMissing: false }
    )

    expect(next.alpha.joined).toBe(false)
    expect(next.alpha.joining).toBe(false)
  })
})
