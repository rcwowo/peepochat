import { describe, expect, test } from "bun:test"

import {
  determineEmoteRatioBucket,
  packEmotePickerRows,
  type EmoteRatioBucket,
} from "@/lib/chat/emotes/picker-layout"

describe("packEmotePickerRows", () => {
  test("packs square and wide emotes into rows within the available width", () => {
    const emotes: Array<{ id: string; bucket: EmoteRatioBucket }> = [
      { id: "a", bucket: 1 },
      { id: "b", bucket: 1 },
      { id: "c", bucket: 2 },
      { id: "d", bucket: 3 },
      { id: "e", bucket: 4 },
    ]

    const rows = packEmotePickerRows(emotes, (e) => e.bucket, 140, 4)

    expect(
      rows.map((row) => row.items.map((item) => [item.emote.id, item.index]))
    ).toEqual([
      [
        ["a", 0],
        ["b", 1],
        ["c", 2],
      ],
      [["d", 3]],
      [["e", 4]],
    ])
  })

  test("returns empty for empty input", () => {
    expect(packEmotePickerRows([], () => 1, 300)).toEqual([])
  })

  test("classifies square dimensions into default bucket 1", () => {
    expect(determineEmoteRatioBucket(28, 28)).toBe(1)
    expect(determineEmoteRatioBucket(0, 0)).toBe(1)
    expect(determineEmoteRatioBucket(56, 28)).toBe(3)
    expect(determineEmoteRatioBucket(112, 28)).toBe(4)
  })
})
