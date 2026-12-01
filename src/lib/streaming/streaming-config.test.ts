import { describe, expect, test } from "bun:test"

import {
  createDefaultStreamingConfig,
  getChatOverlayAppearance,
  mergeRestoredStreamingConfig,
  normalizeStreamingConfig,
  resolveChatOverlayChannel,
  sanitizeStreamingConfigForExport,
} from "@/lib/streaming/streaming-config"

describe("normalizeStreamingConfig", () => {
  test("falls back to defaults for malformed input", () => {
    const inputs = [
      undefined,
      null,
      "nope",
      [],
      42,
      { obs: [], chatOverlay: "x" },
    ]
    for (const input of inputs) {
      expect(normalizeStreamingConfig(input)).toEqual(
        createDefaultStreamingConfig()
      )
    }
  })

  test("is disabled by default", () => {
    expect(createDefaultStreamingConfig().obs.enabled).toBe(false)
  })

  test("repairs invalid fields without discarding valid ones", () => {
    const config = normalizeStreamingConfig({
      obs: { enabled: true, host: "ws://bad", port: 70000, password: "pw" },
      chatOverlay: {
        fontSizePx: 999,
        topFadePercent: 101,
        textStyle: "comic",
        maxMessages: 5,
        channelLogin: "#Foo",
        hiddenUsers: ["@NightBot", "nightbot", " "],
      },
    })
    expect(config.obs).toEqual({
      enabled: true,
      host: "127.0.0.1",
      port: 4455,
      password: "pw",
      doNotDisturbWhileConnected: true,
    })
    expect(config.chatOverlay.fontSizePx).toBe(20)
    expect(config.chatOverlay.topFadePercent).toBe(0)
    expect(config.chatOverlay.textStyle).toBe("shadow")
    expect(config.chatOverlay.maxMessages).toBe(5)
    expect(config.chatOverlay.channelLogin).toBe("foo")
    expect(config.chatOverlay.hiddenUsers).toEqual(["nightbot"])
  })

  test("is stable across repeated normalization", () => {
    const config = normalizeStreamingConfig({
      chatOverlay: { fontFamily: "Inter", hideCommands: true },
    })
    expect(normalizeStreamingConfig(config)).toEqual(config)
  })
})

describe("streaming config helpers", () => {
  test("keeps host-only settings out of the overlay appearance", () => {
    const appearance = getChatOverlayAppearance(
      createDefaultStreamingConfig().chatOverlay
    )
    expect(appearance).toHaveProperty("topFadePercent", 0)
    expect(appearance).not.toHaveProperty("hiddenUsers")
    expect(appearance).not.toHaveProperty("channelLogin")
  })

  test("uses the signed in channel unless another one is picked", () => {
    const { chatOverlay } = createDefaultStreamingConfig()
    expect(resolveChatOverlayChannel(chatOverlay, "Me")).toBe("me")
    expect(resolveChatOverlayChannel(chatOverlay, null)).toBe("")
    expect(
      resolveChatOverlayChannel({ ...chatOverlay, channelLogin: "x" }, "me")
    ).toBe("x")
  })

  test("only restores the saved password for the same server", () => {
    const existing = normalizeStreamingConfig({ obs: { password: "pw" } })
    const exported = sanitizeStreamingConfigForExport(existing)
    expect(exported.obs.password).toBe("")
    expect(mergeRestoredStreamingConfig(exported, existing).obs.password).toBe(
      "pw"
    )

    const elsewhere = normalizeStreamingConfig({ obs: { host: "10.0.0.2" } })
    expect(mergeRestoredStreamingConfig(elsewhere, existing).obs.password).toBe(
      ""
    )
  })
})
