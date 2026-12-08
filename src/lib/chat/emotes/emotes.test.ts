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
  buildThirdPartyEmoteCatalog,
  clearThirdPartyEmoteCache,
  getSevenTvRoomBinding,
  getThirdPartyEmoteSetsWithStatus,
  hydrateMessageEmotes,
  replaceSevenTvChannelEmotesFromSet,
  setSeventvEmoteRenderOptions,
  setThirdPartyEmoteFetchOptions,
  THIRD_PARTY_NEGATIVE_TTL_MS,
  type EmoteCatalogEntry,
} from "@/lib/chat/emotes/emotes"
import { SEVENTV_EMOTE_FLAG_ZERO_WIDTH } from "@/lib/seventv/emotes"
import type { TwitchEmote } from "@/lib/twitch/chat/chat"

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

describe("hydrateMessageEmotes zero-width overlay idempotence", () => {
  test("does not duplicate 7TV zero-width overlays on repeated hydration", () => {
    setSeventvEmoteRenderOptions({ zeroWidthEnabled: true })

    const base: EmoteCatalogEntry = {
      id: "base-1",
      code: "PeepoHappy",
      provider: "7tv",
      imageUrl: "https://cdn.7tv.app/emote/base-1/1x.webp",
    }
    const overlay1: EmoteCatalogEntry = {
      id: "zw-1",
      code: "cvHazmat",
      provider: "7tv",
      imageUrl: "https://cdn.7tv.app/emote/zw-1/1x.webp",
      seventvFlags: SEVENTV_EMOTE_FLAG_ZERO_WIDTH,
    }
    const overlay2: EmoteCatalogEntry = {
      id: "zw-2",
      code: "RainTime",
      provider: "7tv",
      imageUrl: "https://cdn.7tv.app/emote/zw-2/1x.webp",
      seventvFlags: SEVENTV_EMOTE_FLAG_ZERO_WIDTH,
    }

    const catalog = buildThirdPartyEmoteCatalog({
      bttv: { channel: [], global: [] },
      ffz: { channel: [], global: [] },
      "7tv": { channel: [base, overlay1, overlay2], global: [] },
    })

    const raw = {
      text: "PeepoHappy cvHazmat RainTime",
      emotes: [] as TwitchEmote[],
    }

    const first = hydrateMessageEmotes(raw, catalog)
    expect(first).not.toBe(raw)
    expect(first.emotes).toHaveLength(1)
    expect(first.emotes[0]?.overlays?.map((overlay) => overlay.code)).toEqual([
      "cvHazmat",
      "RainTime",
    ])

    const second = hydrateMessageEmotes(first, catalog)
    expect(second).toBe(first)
    expect(second.emotes[0]?.overlays?.map((overlay) => overlay.code)).toEqual([
      "cvHazmat",
      "RainTime",
    ])
  })
})

describe("replaceSevenTvChannelEmotesFromSet ordering", () => {
  test("drops an earlier slower set response when a newer set finishes first", async () => {
    let resolveSetA!: (response: Response) => void
    let resolveSetB!: (response: Response) => void

    spyOn(globalThis, "fetch").mockImplementation(((
      input: RequestInfo | URL
    ) => {
      const url = String(input)
      if (url.includes("betterttv.net/3/cached/emotes/global")) {
        return Promise.resolve(json([]))
      }
      if (url.includes("betterttv.net/3/cached/users/twitch/123")) {
        return Promise.resolve(json({ channelEmotes: [], sharedEmotes: [] }))
      }
      if (url.includes("frankerfacez.com/v1/set/global")) {
        return Promise.resolve(json({ default_sets: [], sets: {} }))
      }
      if (url.includes("frankerfacez.com/v1/room/id/123")) {
        return Promise.resolve(json({ sets: {} }))
      }
      if (url.includes("7tv.io/v3/emote-sets/global")) {
        return Promise.resolve(json({ emotes: [] }))
      }
      if (url.includes("7tv.io/v3/users/twitch/123")) {
        return Promise.resolve(
          json({
            user: {
              id: "u7",
              connections: [{ platform: "TWITCH", id: "123" }],
            },
            emote_set: { id: "set-initial", emotes: [] },
          })
        )
      }
      if (url.includes("7tv.io/v3/emote-sets/set-a")) {
        return new Promise<Response>((resolve) => {
          resolveSetA = resolve
        })
      }
      if (url.includes("7tv.io/v3/emote-sets/set-b")) {
        return new Promise<Response>((resolve) => {
          resolveSetB = resolve
        })
      }
      return Promise.resolve(new Response("", { status: 404 }))
    }) as typeof fetch)

    await getThirdPartyEmoteSetsWithStatus("123", "streamer")

    const reqA = replaceSevenTvChannelEmotesFromSet("123", "set-a")
    const reqB = replaceSevenTvChannelEmotesFromSet("123", "set-b")

    resolveSetB(
      json({
        id: "set-b",
        name: "Set B",
        emotes: [
          {
            id: "eb",
            name: "EmoteB",
            data: {
              host: {
                url: "//cdn.7tv.app/emote/eb",
                files: [{ name: "1x.webp" }],
              },
            },
          },
        ],
      })
    )
    const resB = await reqB
    expect(resB?.setName).toBe("Set B")
    expect(resB?.emotes.map((e) => e.code)).toEqual(["EmoteB"])
    expect(getSevenTvRoomBinding("123")?.emoteSetId).toBe("set-b")

    resolveSetA(
      json({
        id: "set-a",
        name: "Set A",
        emotes: [
          {
            id: "ea",
            name: "EmoteA",
            data: {
              host: {
                url: "//cdn.7tv.app/emote/ea",
                files: [{ name: "1x.webp" }],
              },
            },
          },
        ],
      })
    )
    const resA = await reqA
    expect(resA).toBeNull()
    expect(getSevenTvRoomBinding("123")?.emoteSetId).toBe("set-b")

    const after = await getThirdPartyEmoteSetsWithStatus("123", "streamer")
    expect(after.sets["7tv"].channel.map((e) => e.code)).toEqual(["EmoteB"])
  })
})
