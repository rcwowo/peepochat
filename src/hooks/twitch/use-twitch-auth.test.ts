import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import * as React from "react"
import { createRoot } from "react-dom/client"

import { useTwitchAuth } from "@/hooks/twitch/use-twitch-auth"
import {
  createDefaultConfig,
  type AppConfig,
} from "@/lib/peepochat/peepochat-config"
import { TWITCH_OAUTH_SCOPES } from "@/lib/twitch/auth/oauth"
import {
  helixFetch,
  resetTwitchAuthInvalidation,
} from "@/lib/twitch/auth/helix-fetch"

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

function createConfigWithAccount(token = "stored-token"): AppConfig {
  const base = createDefaultConfig()
  return {
    ...base,
    twitch: {
      ...base.twitch,
      account: {
        id: "100",
        login: "viewer",
        displayName: "Viewer",
        profileImageUrl: "",
        bannerImageUrl: "",
        accessToken: token,
        clientId: "cid",
        scopes: [...TWITCH_OAUTH_SCOPES],
        accessTokenExpiresAt: Date.now() + 3_600_000,
      },
    },
  }
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

function mountAuthHook(initialConfig: AppConfig) {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  let latest!: ReturnType<typeof useTwitchAuth>

  function Harness() {
    const [config, setConfig] = React.useState(initialConfig)
    const updateConfig = React.useCallback(
      (updater: AppConfig | ((current: AppConfig) => AppConfig)) => {
        setConfig((current) =>
          typeof updater === "function" ? updater(current) : updater
        )
      },
      []
    )
    latest = useTwitchAuth({ config, updateConfig })
    return null
  }

  React.act(() => {
    root.render(React.createElement(Harness))
  })

  return {
    get state() {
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
  resetTwitchAuthInvalidation()
})

describe("useTwitchAuth session invalidation", () => {
  test("does not expire the session on temporary 429 or 5xx /validate errors", async () => {
    const resetEpoch = Math.floor((Date.now() + 60_000) / 1000)
    spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ message: "rate limited" }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Ratelimit-Reset": String(resetEpoch),
        },
      })
    )

    const mounted = mountAuthHook(createConfigWithAccount())
    try {
      await React.act(async () => {
        await flushMicrotasks()
      })

      expect(mounted.state.sessionExpired).toBe(false)
      expect(mounted.state.account?.accessToken).toBe("stored-token")
    } finally {
      mounted.unmount()
    }
  })

  test("expires the session when /validate returns 401", async () => {
    spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ message: "invalid access token" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })
    )

    const mounted = mountAuthHook(createConfigWithAccount())
    try {
      await React.act(async () => {
        await flushMicrotasks()
      })

      expect(mounted.state.sessionExpired).toBe(true)
    } finally {
      mounted.unmount()
    }
  })

  test("expires the session when any Helix call returns 401 for the active token", async () => {
    spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            client_id: "cid",
            login: "viewer",
            user_id: "100",
            expires_in: 3600,
            scopes: [...TWITCH_OAUTH_SCOPES],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(new Response("", { status: 401 }))

    const mounted = mountAuthHook(createConfigWithAccount("live-token"))
    try {
      await React.act(async () => {
        await flushMicrotasks()
      })
      expect(mounted.state.sessionExpired).toBe(false)

      await React.act(async () => {
        await helixFetch("https://api.twitch.tv/helix/streams?user_login=foo", {
          headers: {
            Authorization: "Bearer live-token",
            "Client-Id": "cid",
          },
        })
        await flushMicrotasks()
      })

      expect(mounted.state.sessionExpired).toBe(true)
    } finally {
      mounted.unmount()
    }
  })
})
