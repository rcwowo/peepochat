import {
  afterEach,
  describe,
  expect,
  mock,
  setSystemTime,
  spyOn,
  test,
} from "bun:test"

import {
  helixFetch,
  parseHelixRateLimit,
  parseRetryAfterMs,
  resetTwitchAuthInvalidation,
  subscribeToTwitchAuthInvalidation,
} from "@/lib/twitch/auth/helix-fetch"

afterEach(() => {
  mock.restore()
  setSystemTime()
  resetTwitchAuthInvalidation()
})

describe("parseHelixRateLimit and parseRetryAfterMs", () => {
  test("parses Ratelimit-Reset epoch seconds on 429 responses", () => {
    const now = Date.parse("2026-01-01T00:00:00Z")
    const resetSeconds = Math.floor(Date.parse("2026-01-01T00:00:08Z") / 1000)
    const response = new Response("", {
      status: 429,
      headers: {
        "Ratelimit-Remaining": "0",
        "Ratelimit-Reset": String(resetSeconds),
      },
    })

    expect(parseHelixRateLimit(response, now)).toEqual({
      remaining: 0,
      resetAtMs: resetSeconds * 1000,
      retryAfterMs: 8000,
    })
    expect(parseRetryAfterMs(response, now)).toBe(8000)
  })

  test("ignores Ratelimit-Reset on non-429 when remaining is positive", () => {
    const now = Date.parse("2026-01-01T00:00:00Z")
    const resetSeconds = Math.floor(Date.parse("2026-01-01T00:00:30Z") / 1000)
    const response = new Response("", {
      status: 502,
      headers: {
        "Ratelimit-Remaining": "799",
        "Ratelimit-Reset": String(resetSeconds),
      },
    })

    expect(parseRetryAfterMs(response, now)).toBeNull()
  })

  test("clamps past Ratelimit-Reset timestamps to zero", () => {
    const now = Date.parse("2026-01-01T00:01:00Z")
    const resetSeconds = Math.floor(Date.parse("2026-01-01T00:00:30Z") / 1000)
    const response = new Response("", {
      status: 429,
      headers: { "Ratelimit-Reset": String(resetSeconds) },
    })

    expect(parseRetryAfterMs(response, now)).toBe(0)
  })

  test("prefers Retry-After over Ratelimit-Reset when both are present", () => {
    const now = Date.parse("2026-01-01T00:00:00Z")
    const resetSeconds = Math.floor(Date.parse("2026-01-01T00:00:30Z") / 1000)
    const response = new Response("", {
      status: 429,
      headers: {
        "Retry-After": "4",
        "Ratelimit-Reset": String(resetSeconds),
      },
    })

    expect(parseRetryAfterMs(response, now)).toBe(4000)
  })
})

describe("helixFetch", () => {
  test("retries idempotent GET on 429 using Ratelimit-Reset delay", async () => {
    setSystemTime(new Date("2026-01-01T00:00:00Z"))
    const resetSeconds = Math.floor(Date.parse("2026-01-01T00:00:02Z") / 1000)
    const sleeps: number[] = []
    const fetchMock = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response("", {
          status: 429,
          headers: {
            "Ratelimit-Remaining": "0",
            "Ratelimit-Reset": String(resetSeconds),
          },
        })
      )
      .mockResolvedValueOnce(new Response("ok", { status: 200 }))

    const response = await helixFetch("https://api.twitch.tv/helix/users", {
      headers: { Authorization: "Bearer tok" },
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    })

    expect(response.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sleeps).toEqual([2000])
  })

  test("returns 429 immediately when Ratelimit-Reset exceeds maxRetryDelayMs", async () => {
    setSystemTime(new Date("2026-01-01T00:00:00Z"))
    const resetSeconds = Math.floor(Date.parse("2026-01-01T00:01:00Z") / 1000)
    const sleeps: number[] = []
    const fetchMock = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("", {
        status: 429,
        headers: {
          "Ratelimit-Remaining": "0",
          "Ratelimit-Reset": String(resetSeconds),
        },
      })
    )

    const response = await helixFetch("https://api.twitch.tv/helix/users", {
      maxRetryDelayMs: 5000,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    })

    expect(response.status).toBe(429)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sleeps).toEqual([])
  })

  test("retries idempotent GET on 5xx with exponential backoff up to maxRetries", async () => {
    const sleeps: number[] = []
    const fetchMock = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("", { status: 502 }))
      .mockResolvedValueOnce(new Response("", { status: 500 }))

    const response = await helixFetch("https://api.twitch.tv/helix/users", {
      maxRetries: 2,
      baseRetryDelayMs: 100,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    })

    expect(response.status).toBe(500)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(sleeps).toEqual([100, 200])
  })

  test("never retries non-idempotent POST or DELETE on 429 or 5xx", async () => {
    for (const method of ["POST", "DELETE", "PATCH", "PUT"] as const) {
      mock.restore()
      const sleeps: number[] = []
      const fetchMock = spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response("", { status: 503 })
      )

      const response = await helixFetch(
        "https://api.twitch.tv/helix/moderation/chat",
        {
          method,
          sleep: async (ms) => {
            sleeps.push(ms)
          },
        }
      )

      expect(response.status).toBe(503)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(sleeps).toEqual([])
    }
  })

  test("aborts hung requests on timeout and does not retry caller aborts", async () => {
    let attempts = 0
    spyOn(globalThis, "fetch").mockImplementation(((_, init) => {
      attempts += 1
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(
            init.signal?.reason ?? new DOMException("Timed out", "TimeoutError")
          )
        })
      })
    }) as typeof fetch)

    await expect(
      helixFetch("https://api.twitch.tv/helix/users", {
        timeoutMs: 15,
        maxRetries: 1,
        sleep: async () => {},
      })
    ).rejects.toThrow()
    expect(attempts).toBe(2)

    attempts = 0
    const controller = new AbortController()
    const pending = helixFetch("https://api.twitch.tv/helix/users", {
      signal: controller.signal,
      timeoutMs: 10_000,
      maxRetries: 2,
      sleep: async () => {},
    })
    controller.abort(new DOMException("User cancelled", "AbortError"))

    await expect(pending).rejects.toThrow()
    expect(attempts).toBe(1)
  })

  test("routes 401 responses to one deduplicated invalidation emitter per token", async () => {
    const invalidated: string[] = []
    const unsubscribe = subscribeToTwitchAuthInvalidation((token) => {
      invalidated.push(token)
    })

    try {
      const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
        (async () =>
          new Response("", { status: 401 })) as unknown as typeof fetch
      )

      await Promise.all([
        helixFetch("https://api.twitch.tv/helix/streams", {
          headers: { Authorization: "Bearer secret-token", "Client-Id": "cid" },
        }),
        helixFetch("https://api.twitch.tv/helix/chat/badges/global", {
          headers: { Authorization: "Bearer secret-token", "Client-Id": "cid" },
        }),
      ])

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(invalidated).toEqual(["secret-token"])

      resetTwitchAuthInvalidation("secret-token")
      await helixFetch("https://api.twitch.tv/helix/users", {
        headers: { Authorization: "Bearer secret-token", "Client-Id": "cid" },
      })
      expect(invalidated).toEqual(["secret-token", "secret-token"])
    } finally {
      unsubscribe()
    }
  })

  test("does not notify auth invalidation on 429 or 5xx", async () => {
    const invalidated: string[] = []
    const unsubscribe = subscribeToTwitchAuthInvalidation((token) => {
      invalidated.push(token)
    })

    try {
      spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response("", { status: 429 }))
        .mockResolvedValueOnce(new Response("", { status: 503 }))

      await helixFetch("https://api.twitch.tv/helix/users", {
        headers: { Authorization: "Bearer secret-token" },
        maxRetries: 0,
      })
      await helixFetch("https://api.twitch.tv/helix/users", {
        headers: { Authorization: "Bearer secret-token" },
        maxRetries: 0,
      })

      expect(invalidated).toEqual([])
    } finally {
      unsubscribe()
    }
  })
})
