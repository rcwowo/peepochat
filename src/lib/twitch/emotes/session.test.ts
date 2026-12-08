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
  clearTwitchEmoteSessionCache,
  loadTwitchEmotesForComposer,
  TWITCH_EMOTE_NEGATIVE_TTL_MS,
} from "@/lib/twitch/emotes/session"

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

beforeEach(() => {
  clearTwitchEmoteSessionCache()
})

afterEach(() => {
  mock.restore()
  setSystemTime()
  clearTwitchEmoteSessionCache()
})

describe("Twitch emote session negative caching and retries", () => {
  test("does not permanently cache failed user or channel emote fetches and retries only failed endpoints after TTL", async () => {
    const start = Date.parse("2026-01-01T00:00:00Z")
    setSystemTime(new Date(start))

    let failUserEmotes = true
    let failChannelEmotes = true
    const urls: string[] = []

    spyOn(globalThis, "fetch").mockImplementation((async (
      input: RequestInfo | URL
    ) => {
      const url = String(input)
      urls.push(url)

      if (url.includes("/helix/chat/emotes/global")) {
        return json({
          data: [{ id: "g1", name: "Kappa" }],
        })
      }
      if (url.includes("/helix/chat/emotes/user")) {
        if (failUserEmotes) {
          return new Response("", { status: 400 })
        }
        return json({
          data: [{ id: "u1", name: "UserSub" }],
        })
      }
      if (url.includes("/helix/chat/emotes?broadcaster_id=42")) {
        if (failChannelEmotes) {
          return new Response("", { status: 400 })
        }
        return json({
          data: [{ id: "c1", name: "ChanEmote" }],
        })
      }

      return new Response("", { status: 404 })
    }) as typeof fetch)

    const auth = {
      roomId: "42",
      accessToken: "tok",
      clientId: "cid",
      userId: "me",
    }

    const first = await loadTwitchEmotesForComposer(auth)
    expect(first.complete).toBe(false)
    expect(first.global.map((e) => e.name)).toEqual(["Kappa"])
    expect(first.userAll).toEqual([])
    expect(first.channel).toEqual([])
    expect(urls).toHaveLength(3)

    urls.length = 0
    failUserEmotes = false
    failChannelEmotes = false

    const duringCooldown = await loadTwitchEmotesForComposer(auth)
    expect(duringCooldown.complete).toBe(false)
    expect(duringCooldown.global.map((e) => e.name)).toEqual(["Kappa"])
    expect(urls).toEqual([])

    setSystemTime(new Date(start + TWITCH_EMOTE_NEGATIVE_TTL_MS + 1))

    const second = await loadTwitchEmotesForComposer(auth)
    expect(second.complete).toBe(true)
    expect(second.global.map((e) => e.name)).toEqual(["Kappa"])
    expect(second.userAll.map((e) => e.name)).toEqual(["UserSub"])
    expect(second.channel.map((e) => e.name)).toEqual(["ChanEmote"])
    expect(urls.some((url) => url.includes("/helix/chat/emotes/global"))).toBe(
      false
    )
    expect(urls).toHaveLength(2)
  })
})
