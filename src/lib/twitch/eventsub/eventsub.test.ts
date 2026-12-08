import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { TwitchApiError } from "@/lib/twitch/auth/api"
import {
  MAX_EVENTSUB_SESSION_SUBSCRIPTIONS,
  TwitchEventSubClient,
  type TwitchEventSubDesiredSubscription,
} from "@/lib/twitch/eventsub/eventsub"

class MockWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readonly url: string
  readyState = MockWebSocket.CONNECTING
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  closed = false

  constructor(url: string) {
    this.url = url
    sockets.push(this)
  }

  open() {
    if (this.readyState !== MockWebSocket.CONNECTING) return
    this.readyState = MockWebSocket.OPEN
    this.onopen?.(new Event("open"))
  }

  receive(payload: unknown) {
    this.onmessage?.({
      data: JSON.stringify(payload),
    } as MessageEvent)
  }

  welcome(sessionId: string, keepaliveSeconds = 30) {
    this.open()
    this.receive({
      metadata: {
        message_id: `welcome-${sessionId}-${Math.random()}`,
        message_type: "session_welcome",
        message_timestamp: new Date().toISOString(),
      },
      payload: {
        session: {
          id: sessionId,
          keepalive_timeout_seconds: keepaliveSeconds,
          reconnect_url: null,
        },
      },
    })
  }

  reconnect(reconnectUrl: string) {
    this.receive({
      metadata: {
        message_id: `reconnect-${Math.random()}`,
        message_type: "session_reconnect",
        message_timestamp: new Date().toISOString(),
      },
      payload: {
        session: {
          id: "old",
          reconnect_url: reconnectUrl,
        },
      },
    })
  }

  close() {
    if (this.readyState >= MockWebSocket.CLOSING) return
    this.closed = true
    this.readyState = MockWebSocket.CLOSED
    this.onclose?.({ code: 1000 } as CloseEvent)
  }
}

let sockets: MockWebSocket[] = []

function sub(
  broadcasterId: string,
  type = "automod.message.hold",
  channelLogin = `chan${broadcasterId}`
): TwitchEventSubDesiredSubscription {
  return {
    type,
    version: "2",
    condition: {
      broadcaster_user_id: broadcasterId,
      moderator_user_id: "mod-1",
    },
    channelLogin,
  }
}

function createdSub(
  subscription: {
    type: string
    version: string
    condition: Record<string, string>
  },
  id: string
) {
  return {
    id,
    status: "enabled",
    type: subscription.type,
    version: subscription.version,
    condition: subscription.condition,
    createdAt: "2026-01-01T00:00:00.000Z",
  }
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await wait(5)
  }
  throw new Error("Timed out waiting for condition")
}

describe("TwitchEventSubClient", () => {
  const originalWebSocket = globalThis.WebSocket
  let activeClients: TwitchEventSubClient[] = []

  beforeEach(() => {
    sockets = []
    activeClients = []
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  })

  afterEach(() => {
    for (const client of activeClients) {
      client.disconnect()
    }
    globalThis.WebSocket = originalWebSocket
  })

  function createClient(
    options: ConstructorParameters<typeof TwitchEventSubClient>[0]
  ) {
    const client = new TwitchEventSubClient(options)
    activeClients.push(client)
    return client
  }

  test("retries transient 5xx and network failures on a backoff timer without channel changes", async () => {
    const attempts = new Map<string, number>()
    const created: string[] = []

    const client = createClient({
      retryMinMs: 15,
      retryMaxMs: 40,
      createSubscription: async ({ subscription }) => {
        const id = subscription.condition.broadcaster_user_id
        const count = (attempts.get(id) ?? 0) + 1
        attempts.set(id, count)

        if (id === "1" && count === 1) {
          throw new TwitchApiError("Service Unavailable", 503)
        }
        if (id === "2" && count <= 2) {
          throw new TypeError("network failed")
        }
        created.push(id)
        return createdSub(subscription, `helix-${id}`)
      },
      deleteSubscription: async () => undefined,
    })

    client.setAuth({
      accessToken: "token",
      clientId: "client",
      userId: "mod-1",
    })
    client.setDesiredSubscriptions([sub("1"), sub("2")])

    expect(sockets).toHaveLength(1)
    sockets[0].welcome("session-1")

    await waitFor(() => created.includes("1") && created.includes("2"))

    expect(attempts.get("1")).toBe(2)
    expect(attempts.get("2")).toBe(3)
    expect(created.sort()).toEqual(["1", "2"])
  })

  test("records every 403 key independently and still reports 401 after 403s", async () => {
    const authFailures: string[] = []
    const requested: string[] = []

    const client = createClient({
      retryMinMs: 20,
      createSubscription: async ({ subscription }) => {
        const id = subscription.condition.broadcaster_user_id
        requested.push(id)
        if (id === "1" || id === "2") {
          throw new TwitchApiError("Forbidden", 403)
        }
        if (id === "3") {
          throw new TwitchApiError("Unauthorized", 401)
        }
        return createdSub(subscription, `helix-${id}`)
      },
      deleteSubscription: async () => undefined,
    })

    client.setAuth({
      accessToken: "token",
      clientId: "client",
      userId: "mod-1",
      onAuthFailure: (reason) => authFailures.push(reason),
    })
    client.setDesiredSubscriptions([sub("1"), sub("2"), sub("3")])
    sockets[0].welcome("session-1")

    await waitFor(() => authFailures.length === 1)
    expect(authFailures).toEqual(["expired"])
    expect(requested.sort()).toEqual(["1", "2", "3"])

    requested.length = 0
    client.setDesiredSubscriptions([sub("1"), sub("2"), sub("4")])
    await waitFor(() => requested.includes("4"))
    await wait(30)

    expect(requested).toEqual(["4"])
  })

  test("prunes permissionDeniedKeys per key instead of clearing wholesale on desired changes", async () => {
    const requested: string[] = []
    let denySub1 = true

    const client = createClient({
      retryMinMs: 20,
      createSubscription: async ({ subscription }) => {
        const id = subscription.condition.broadcaster_user_id
        requested.push(id)
        if ((id === "1" && denySub1) || id === "2") {
          throw new TwitchApiError("Forbidden", 403)
        }
        return createdSub(subscription, `helix-${id}`)
      },
      deleteSubscription: async () => undefined,
    })

    client.setAuth({
      accessToken: "token",
      clientId: "client",
      userId: "mod-1",
    })
    client.setDesiredSubscriptions([sub("1"), sub("2")])
    sockets[0].welcome("session-1")

    await waitFor(() => requested.length === 2)
    requested.length = 0

    client.setDesiredSubscriptions([sub("1"), sub("2"), sub("3")])
    await waitFor(() => requested.includes("3"))
    await wait(25)
    expect(requested).toEqual(["3"])

    requested.length = 0
    client.setDesiredSubscriptions([sub("2"), sub("3")])
    await wait(25)
    expect(requested).toEqual([])

    denySub1 = false
    client.setDesiredSubscriptions([sub("1"), sub("2"), sub("3")])
    await waitFor(() => requested.includes("1"))
    await wait(25)
    expect(requested).toEqual(["1"])
  })

  test("arms a welcome timeout on initial sockets and migration sockets", async () => {
    const client = createClient({
      welcomeTimeoutMs: 25,
      reconnectMinMs: 10,
      reconnectMaxMs: 20,
      createSubscription: async ({ subscription }) =>
        createdSub(
          subscription,
          `helix-${subscription.condition.broadcaster_user_id}`
        ),
      deleteSubscription: async () => undefined,
    })

    client.setAuth({
      accessToken: "token",
      clientId: "client",
      userId: "mod-1",
    })
    client.setDesiredSubscriptions([sub("1")])

    expect(sockets).toHaveLength(1)
    sockets[0].open()

    await waitFor(() => sockets.length >= 2)
    expect(sockets[0].closed).toBe(true)

    sockets[1].welcome("session-live")
    sockets[1].reconnect("wss://eventsub.wss.twitch.tv/ws?migrate=1")

    expect(sockets).toHaveLength(3)
    expect(sockets[2].url).toBe("wss://eventsub.wss.twitch.tv/ws?migrate=1")
    sockets[2].open()

    await waitFor(() => sockets.length >= 4)
    expect(sockets[2].closed).toBe(true)
    expect(sockets[1].closed).toBe(true)
    expect(sockets[3].url).toBe("wss://eventsub.wss.twitch.tv/ws")
  })

  test("caps subscriptions deterministically to the earliest desired entries", async () => {
    expect(MAX_EVENTSUB_SESSION_SUBSCRIPTIONS).toBe(290)

    const created: string[] = []
    const deleted: string[] = []

    const client = createClient({
      maxSubscriptions: 3,
      createSubscription: async ({ subscription }) => {
        const id = subscription.condition.broadcaster_user_id
        created.push(id)
        return createdSub(subscription, `helix-${id}`)
      },
      deleteSubscription: async ({ subscriptionId }) => {
        deleted.push(subscriptionId)
      },
    })

    client.setAuth({
      accessToken: "token",
      clientId: "client",
      userId: "mod-1",
    })
    client.setDesiredSubscriptions([
      sub("1"),
      sub("2"),
      sub("3"),
      sub("4"),
      sub("5"),
    ])
    sockets[0].welcome("session-1")

    await waitFor(() => created.length === 3)
    await wait(25)
    expect(created.sort()).toEqual(["1", "2", "3"])

    created.length = 0
    client.setDesiredSubscriptions([sub("0"), sub("1"), sub("2"), sub("3")])
    await waitFor(() => deleted.includes("helix-3") && created.includes("0"))
    expect(deleted).toEqual(["helix-3"])
    expect(created).toEqual(["0"])
  })

  test("keeps backing off on flapping EventSub sockets and resets only after staying stable", async () => {
    const client = createClient({
      reconnectMinMs: 20,
      reconnectMaxMs: 500,
      stableConnectionMs: 60,
      random: () => 0,
      createSubscription: async ({ subscription }) =>
        createdSub(subscription, "helix-1"),
      deleteSubscription: async () => undefined,
    })

    client.setAuth({
      accessToken: "token",
      clientId: "client",
      userId: "mod-1",
    })
    client.setDesiredSubscriptions([sub("1")])

    sockets[0].welcome("session-1")
    sockets[0].close()

    await wait(35)
    expect(sockets).toHaveLength(2)

    sockets[1].welcome("session-2")
    sockets[1].close()

    await wait(25)
    expect(sockets).toHaveLength(2)

    await wait(35)
    expect(sockets).toHaveLength(3)

    sockets[2].welcome("session-3")
    await wait(75)
    sockets[2].close()

    await wait(35)
    expect(sockets).toHaveLength(4)
  })

  test("reconnectIfNeeded immediately reconnects from pending backoff", () => {
    let fakeNow = 10_000
    const client = createClient({
      reconnectMinMs: 60_000,
      now: () => fakeNow,
      random: () => 0,
      createSubscription: async ({ subscription }) =>
        createdSub(subscription, "helix-1"),
      deleteSubscription: async () => undefined,
    })

    client.setAuth({
      accessToken: "token",
      clientId: "client",
      userId: "mod-1",
    })
    client.setDesiredSubscriptions([sub("1")])
    sockets[0].close()
    expect(sockets).toHaveLength(1)

    client.reconnectIfNeeded()
    expect(sockets).toHaveLength(2)

    sockets[1].close()
    client.reconnectIfNeeded()
    expect(sockets).toHaveLength(2)

    fakeNow += 1_500
    client.reconnectIfNeeded()
    expect(sockets).toHaveLength(3)
  })
})
