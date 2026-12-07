import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  setSystemTime,
  spyOn,
  test,
} from "bun:test"

import {
  AVATAR_NEGATIVE_TTL_MS,
  clearUserAvatarCache,
  fetchUserAvatarUrl,
  getCachedUserAvatarUrl,
} from "@/lib/twitch/channel/user-avatars"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

beforeEach(() => {
  clearUserAvatarCache()
})

afterEach(() => {
  clearUserAvatarCache()
  mock.restore()
  setSystemTime()
})

describe("user-avatars negative caching and cache clearing", () => {
  test("negative-caches failures for the TTL and retries after expiry", async () => {
    const start = Date.parse("2026-01-01T00:00:00Z")
    setSystemTime(new Date(start))

    let shouldFail = true
    const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
      (async () => {
        if (shouldFail) {
          return new Response("", { status: 400 })
        }
        return jsonResponse({
          data: [
            {
              id: "1",
              login: "alice",
              display_name: "Alice",
              profile_image_url: "https://cdn.example/alice.png",
            },
          ],
        })
      }) as unknown as typeof fetch
    )

    expect(await fetchUserAvatarUrl("alice", "tok", "cid")).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(getCachedUserAvatarUrl("alice")).toBeNull()

    shouldFail = false
    expect(await fetchUserAvatarUrl("alice", "tok", "cid")).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    setSystemTime(new Date(start + AVATAR_NEGATIVE_TTL_MS + 1))
    expect(getCachedUserAvatarUrl("alice")).toBeUndefined()

    expect(await fetchUserAvatarUrl("alice", "tok", "cid")).toBe(
      "https://cdn.example/alice.png"
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(getCachedUserAvatarUrl("alice")).toBe(
      "https://cdn.example/alice.png"
    )

    clearUserAvatarCache()
    expect(getCachedUserAvatarUrl("alice")).toBeUndefined()
  })
})
