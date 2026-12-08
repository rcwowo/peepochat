import { describe, expect, test } from "bun:test"

import { computeReconnectDelayMs } from "@/lib/net/reconnect-backoff"

describe("computeReconnectDelayMs", () => {
  test("doubles exponentially with deterministic jitter and respects maxMs", () => {
    expect(
      computeReconnectDelayMs({
        attempt: 0,
        minMs: 1_000,
        maxMs: 60_000,
        random: () => 0,
      })
    ).toBe(1_000)

    expect(
      computeReconnectDelayMs({
        attempt: 0,
        minMs: 1_000,
        maxMs: 60_000,
        random: () => 1,
      })
    ).toBe(1_250)

    expect(
      computeReconnectDelayMs({
        attempt: 2,
        minMs: 1_000,
        maxMs: 60_000,
        random: () => 0.5,
      })
    ).toBe(4_500)

    expect(
      computeReconnectDelayMs({
        attempt: 10,
        minMs: 1_000,
        maxMs: 10_000,
        random: () => 1,
      })
    ).toBe(10_000)
  })
})
