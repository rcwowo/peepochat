import { describe, expect, test } from "bun:test"

import {
  buildObsUrl,
  isValidObsHost,
  isValidObsPort,
  normalizeObsHost,
} from "@/lib/obs/obs-endpoint"

describe("OBS endpoint", () => {
  test.each(["127.0.0.1", "localhost", "stream-pc.local", "::1", "[::1]"])(
    "accepts %s",
    (host) => {
      expect(isValidObsHost(host)).toBe(true)
    }
  )

  test.each([
    "",
    "ws://localhost",
    "localhost:4455",
    "host/path",
    "user@host",
    "host#x",
    "999.1.1.1",
    ":::",
  ])("rejects %p", (host) => {
    expect(isValidObsHost(host)).toBe(false)
  })

  test("validates ports", () => {
    expect([1, 4455, 65535].every(isValidObsPort)).toBe(true)
    expect([0, 65536, 1.5, Number.NaN].some(isValidObsPort)).toBe(false)
  })

  test("builds URLs", () => {
    expect(normalizeObsHost(" LocalHost ")).toBe("localhost")
    expect(buildObsUrl("localhost", 4455)).toBe("ws://localhost:4455")
    expect(buildObsUrl("[::1]", 4455)).toBe("ws://[::1]:4455")
  })
})
