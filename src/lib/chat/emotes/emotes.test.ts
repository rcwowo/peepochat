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
  clearThirdPartyEmoteCache,
  getThirdPartyEmoteSetsWithStatus,
  setThirdPartyEmoteFetchOptions,
  THIRD_PARTY_NEGATIVE_TTL_MS,
} from "@/lib/chat/emotes/emotes"

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

beforeEach(() => {
  clearThirdPartyEmoteCache()
  setThirdPartyEmoteFetchOptions({
    bttvEnabled: true,
    ffzEnabled: true,
    seventvEnabled: true,
    showUnlistedEmotes: true,
  })
})

afterEach(() => {
  mock.restore()
  setSystemTime()
  clearThirdPartyEmoteCache()
})

describe("third-party emote negative caching and per-provider retry", () => {
  test("keeps successful providers visible and retries only failed providers after negative TTL", async () => {
    const start = Date.parse("2026-01-01T00:00:00Z")
    setSystemTime(new Date(start))

    let sevenTvRoomFail = true
    const requestedUrls: string[] = []

    spyOn(globalThis, "fetch").mockImplementation((async (
      input: RequestInfo | URL
    ) => {
      const url = String(input)
      requestedUrls.push(url)

      if (url.includes("betterttv.net/3/cached/emotes/global")) {
        return json([{ id: "bg1", code: "BttvGlobal" }])
      }
      if (url.includes("betterttv.net/3/cached/users/twitch/123")) {
        return json({
          id: "u1",
          channelEmotes: [{ id: "bc1", code: "BttvChan" }],
          sharedEmotes: [],
        })
      }
      if (url.includes("frankerfacez.com/v1/set/global")) {
        return json({ default_sets: [1], sets: { "1": { emoticons: [] } } })
      }
      if (url.includes("frankerfacez.com/v1/room/id/123")) {
        return json({ sets: {} })
      }
      if (url.includes("7tv.io/v3/emote-sets/global")) {
        return json({ emotes: [] })
      }
      if (url.includes("7tv.io/v3/users/twitch/123")) {
        if (sevenTvRoomFail) {
          return new Response("", { status: 503 })
        }
        return json({
          emote_set: {
            id: "set1",
            emotes: [
              {
                id: "s1",
                name: "SevenTvChan",
                data: {
                  host: {
                    url: "//cdn.7tv.app/emote/s1",
                    files: [{ name: "1x.webp" }],
                  },
                },
              },
            ],
          },
        })
      }

      return new Response("", { status: 404 })
    }) as typeof fetch)

    const first = await getThirdPartyEmoteSetsWithStatus("123", "streamer")
    expect(first.complete).toBe(false)
    expect(first.sets.bttv.channel.map((e) => e.code)).toEqual(["BttvChan"])
    expect(first.sets.bttv.global.map((e) => e.code)).toEqual(["BttvGlobal"])
    expect(first.sets["7tv"].channel).toEqual([])
    expect(requestedUrls).toHaveLength(6)

    requestedUrls.length = 0
    sevenTvRoomFail = false

    const duringCooldown = await getThirdPartyEmoteSetsWithStatus(
      "123",
      "streamer"
    )
    expect(duringCooldown.complete).toBe(false)
    expect(duringCooldown.sets.bttv.channel.map((e) => e.code)).toEqual([
      "BttvChan",
    ])
    expect(requestedUrls).toEqual([])

    setSystemTime(new Date(start + THIRD_PARTY_NEGATIVE_TTL_MS + 1))

    const retried = await getThirdPartyEmoteSetsWithStatus("123", "streamer")
    expect(retried.complete).toBe(true)
    expect(retried.sets.bttv.channel.map((e) => e.code)).toEqual(["BttvChan"])
    expect(retried.sets["7tv"].channel.map((e) => e.code)).toEqual([
      "SevenTvChan",
    ])
    expect(requestedUrls).toEqual(["https://7tv.io/v3/users/twitch/123"])
  })

  test("treats 404 on room emote endpoints as an empty success", async () => {
    const requestedUrls: string[] = []
    spyOn(globalThis, "fetch").mockImplementation((async (
      input: RequestInfo | URL
    ) => {
      const url = String(input)
      requestedUrls.push(url)

      if (url.includes("betterttv.net/3/cached/emotes/global")) return json([])
      if (url.includes("frankerfacez.com/v1/set/global")) {
        return json({ default_sets: [], sets: {} })
      }
      if (url.includes("7tv.io/v3/emote-sets/global"))
        return json({ emotes: [] })
      return new Response("", { status: 404 })
    }) as typeof fetch)

    const first = await getThirdPartyEmoteSetsWithStatus("999", "nobody")
    expect(first.complete).toBe(true)
    expect(requestedUrls).toHaveLength(6)

    requestedUrls.length = 0
    const second = await getThirdPartyEmoteSetsWithStatus("999", "nobody")
    expect(second.complete).toBe(true)
    expect(requestedUrls).toEqual([])
  })
})
