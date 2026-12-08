import {
  afterEach,
  describe,
  expect,
  mock,
  setSystemTime,
  spyOn,
  test,
} from "bun:test"
import * as React from "react"
import { createRoot } from "react-dom/client"

import {
  BADGE_RETRY_BASE_MS,
  useChatBadges,
} from "@/hooks/chat-ui/use-chat-badges"
import type { TwitchAccount } from "@/lib/peepochat/peepochat-config"

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const ACCOUNT: TwitchAccount = {
  id: "1",
  login: "viewer",
  displayName: "Viewer",
  profileImageUrl: "",
  bannerImageUrl: "",
  accessToken: "token",
  clientId: "cid",
  scopes: [],
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

function mountBadgesHook(account: TwitchAccount | null) {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  let latest!: ReturnType<typeof useChatBadges>

  function Harness() {
    latest = useChatBadges(account)
    return null
  }

  React.act(() => {
    root.render(React.createElement(Harness))
  })

  return {
    get api() {
      return latest
    },
    unmount() {
      React.act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

afterEach(() => {
  mock.restore()
  setSystemTime()
})

describe("useChatBadges failure recovery", () => {
  test("does not mark a failed room permanently loaded and succeeds on retry after backoff", async () => {
    const start = Date.parse("2026-01-01T00:00:00Z")
    setSystemTime(new Date(start))

    let failChannel = true
    let channelRequests = 0

    spyOn(globalThis, "fetch").mockImplementation((async (
      input: RequestInfo | URL
    ) => {
      const url = String(input)
      if (url.includes("/helix/chat/badges/global")) {
        return json({
          data: [
            {
              set_id: "staff",
              versions: [
                {
                  id: "1",
                  title: "Staff",
                  description: "Staff",
                  image_url_1x: "https://cdn/staff-1x",
                  image_url_2x: "https://cdn/staff-2x",
                  image_url_4x: "https://cdn/staff-4x",
                },
              ],
            },
          ],
        })
      }
      if (url.includes("/helix/chat/badges?broadcaster_id=77")) {
        channelRequests += 1
        if (failChannel) {
          return new Response("", { status: 400 })
        }
        return json({
          data: [
            {
              set_id: "subscriber",
              versions: [
                {
                  id: "0",
                  title: "Sub",
                  description: "Sub",
                  image_url_1x: "https://cdn/sub-1x",
                  image_url_2x: "https://cdn/sub-2x",
                  image_url_4x: "https://cdn/sub-4x",
                },
              ],
            },
          ],
        })
      }

      return new Response("", { status: 404 })
    }) as typeof fetch)

    const mounted = mountBadgesHook(ACCOUNT)
    try {
      await React.act(async () => {
        await flushMicrotasks()
      })

      expect(mounted.api.getBadgeCatalog("77").has("staff:1")).toBe(true)

      await React.act(async () => {
        mounted.api.loadBadgesForRoom("77")
        await flushMicrotasks()
      })

      expect(channelRequests).toBe(1)
      expect(mounted.api.getBadgeCatalog("77").has("subscriber:0")).toBe(false)

      failChannel = false

      await React.act(async () => {
        mounted.api.loadBadgesForRoom("77")
        await flushMicrotasks()
      })
      expect(channelRequests).toBe(1)

      setSystemTime(new Date(start + BADGE_RETRY_BASE_MS + 1))

      await React.act(async () => {
        mounted.api.loadBadgesForRoom("77")
        await flushMicrotasks()
      })

      expect(channelRequests).toBe(2)
      expect(mounted.api.getBadgeCatalog("77").has("subscriber:0")).toBe(true)
      expect(mounted.api.getBadgeCatalog("77").has("staff:1")).toBe(true)
    } finally {
      mounted.unmount()
    }
  })
})
