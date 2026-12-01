import { describe, expect, test } from "bun:test"

import {
  buildChatOverlayLink,
  isChatOverlayPath,
  parseChatOverlayHash,
} from "@/lib/streaming/overlay-link"

describe("overlay link", () => {
  test("round-trips the endpoint and keeps it out of the request", () => {
    const endpoint = { host: "::1", port: 4456, password: "p&ss=#w örd+%" }
    const url = new URL(buildChatOverlayLink("https://chat.rcw.lol", endpoint))
    expect(url.pathname).toBe("/overlay/chat")
    expect(url.search).toBe("")
    expect(parseChatOverlayHash(url.hash)).toEqual(endpoint)
  })

  test("supports servers without a password", () => {
    const link = buildChatOverlayLink("http://localhost:5173", {
      host: "127.0.0.1",
      port: 4455,
      password: "",
    })
    expect(link).not.toContain("password")
    expect(parseChatOverlayHash(new URL(link).hash)?.password).toBe("")
  })

  test.each(["", "#host=127.0.0.1", "#port=4455", "#host=a/b&port=1"])(
    "rejects %p",
    (hash) => {
      expect(parseChatOverlayHash(hash)).toBeNull()
    }
  )

  test("matches the overlay path", () => {
    expect(isChatOverlayPath("/overlay/chat")).toBe(true)
    expect(isChatOverlayPath("/overlay/chat/")).toBe(true)
    expect(isChatOverlayPath("/overlay")).toBe(false)
    expect(isChatOverlayPath("/app")).toBe(false)
  })
})
