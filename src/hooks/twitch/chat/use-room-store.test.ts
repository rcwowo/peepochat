import { describe, expect, test } from "bun:test"

import {
  applyRoomUpdate,
  haveRoomIdsChanged,
} from "@/hooks/twitch/chat/use-room-store"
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

describe("haveRoomIdsChanged", () => {
  test("returns false when only room timelines or flags change", () => {
    const current = {
      alpha: { ...createEmptyRoom("alpha"), roomId: "1" },
      beta: { ...createEmptyRoom("beta"), roomId: "2" },
    }
    const next = {
      ...current,
      alpha: { ...current.alpha, joined: true },
    }

    expect(haveRoomIdsChanged(current, next)).toBe(false)
  })

  test("returns true when a room is added, removed, or changes roomId", () => {
    const current = {
      alpha: { ...createEmptyRoom("alpha"), roomId: "1" },
    }

    expect(
      haveRoomIdsChanged(current, {
        ...current,
        beta: { ...createEmptyRoom("beta"), roomId: "2" },
      })
    ).toBe(true)
    expect(haveRoomIdsChanged(current, {})).toBe(true)
    expect(
      haveRoomIdsChanged(current, {
        alpha: { ...current.alpha, roomId: "99" },
      })
    ).toBe(true)
  })
})
