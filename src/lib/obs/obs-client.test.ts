import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test"

import { createObsAuthentication, ObsClient } from "@/lib/obs/obs-client"

class FakeSocket {
  readyState = 1
  sent: { op: number; d: Record<string, unknown> }[] = []
  closed = false
  onmessage: WebSocket["onmessage"] = null
  onclose: WebSocket["onclose"] = null

  send(data: unknown) {
    this.sent.push(JSON.parse(String(data)))
  }

  close() {
    this.closed = true
    this.readyState = 3
  }

  receive(op: number, d: Record<string, unknown>) {
    this.receiveRaw(JSON.stringify({ op, d }))
  }

  receiveRaw(data: unknown) {
    this.onmessage?.call(
      this as unknown as WebSocket,
      { data } as MessageEvent<unknown>
    )
  }

  drop(code = 1006) {
    this.readyState = 3
    this.onclose?.call(this as unknown as WebSocket, { code } as CloseEvent)
  }
}

const ENDPOINT = { host: "127.0.0.1", port: 4455, password: "hunter2" }
const CHALLENGE = { challenge: "challenge", salt: "salt" }

function setup() {
  const sockets: FakeSocket[] = []
  const urls: string[] = []
  const client = new ObsClient({
    createSocket: (url) => {
      urls.push(url)
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket
    },
  })
  return { client, sockets, urls }
}

async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 100 && !condition(); attempt++) {
    await Bun.sleep(1)
  }
  expect(condition()).toBe(true)
}

function connectWithoutAuth(client: ObsClient, sockets: FakeSocket[]) {
  client.connect(ENDPOINT)
  const socket = sockets.at(-1)!
  socket.receive(0, { rpcVersion: 1 })
  socket.receive(2, { negotiatedRpcVersion: 1 })
  return socket
}

describe("createObsAuthentication", () => {
  test("matches the obs-websocket protocol", async () => {
    const hash = (value: string) =>
      new Bun.CryptoHasher("sha256").update(value).digest("base64")
    expect(await createObsAuthentication("hunter2", "salt", "challenge")).toBe(
      hash(hash("hunter2salt") + "challenge")
    )
  })

  test("handles passwords outside of latin1", async () => {
    const hash = (value: string) =>
      new Bun.CryptoHasher("sha256").update(value).digest("base64")
    expect(await createObsAuthentication("pässwörd🔒", "s", "c")).toBe(
      hash(hash("pässwörd🔒s") + "c")
    )
  })
})

describe("ObsClient", () => {
  test("answers the authentication challenge", async () => {
    const { client, sockets, urls } = setup()
    client.connect(ENDPOINT)
    expect(urls).toEqual(["ws://127.0.0.1:4455"])
    expect(client.getSnapshot()).toEqual({ state: "connecting" })

    const socket = sockets[0]!
    socket.receive(0, { rpcVersion: 1, authentication: CHALLENGE })
    await until(() => socket.sent.length === 1)
    expect(socket.sent[0]).toEqual({
      op: 1,
      d: {
        rpcVersion: 1,
        eventSubscriptions: 1,
        authentication: await createObsAuthentication(
          "hunter2",
          "salt",
          "challenge"
        ),
      },
    })

    socket.receive(2, { negotiatedRpcVersion: 1 })
    expect(client.getSnapshot()).toEqual({ state: "connected" })
    client.disconnect()
  })

  test("fails without sending anything when a password is required", () => {
    const { client, sockets } = setup()
    client.connect({ ...ENDPOINT, password: "" })
    sockets[0]!.receive(0, { rpcVersion: 1, authentication: CHALLENGE })
    expect(client.getSnapshot()).toEqual({
      state: "failed",
      reason: "authentication",
    })
    expect(sockets[0]!.sent).toEqual([])
    expect(sockets[0]!.closed).toBe(true)
  })

  test.each([
    [4009, "authentication"],
    [4010, "unsupported-version"],
    [4011, "kicked"],
  ] as const)("does not retry after close code %d", (code, reason) => {
    const { client, sockets } = setup()
    client.connect(ENDPOINT)
    sockets[0]!.drop(code)
    expect(client.getSnapshot()).toEqual({ state: "failed", reason })
    client.connect(ENDPOINT)
    expect(sockets).toHaveLength(2)
    client.disconnect()
  })

  test("rejects invalid endpoints without opening a socket", () => {
    const { client, sockets } = setup()
    client.connect({ ...ENDPOINT, host: "ws://nope" })
    expect(client.getSnapshot()).toEqual({
      state: "failed",
      reason: "invalid-endpoint",
    })
    expect(sockets).toHaveLength(0)
  })

  test("reports connections the browser blocks", () => {
    const client = new ObsClient({
      createSocket: () => {
        throw new DOMException("blocked", "SecurityError")
      },
    })
    client.connect(ENDPOINT)
    expect(client.getSnapshot()).toEqual({
      state: "failed",
      reason: "insecure-context",
    })
  })

  test("only broadcasts while connected", async () => {
    const { client, sockets } = setup()
    const unsent = { ok: false, code: null } as const
    expect(await client.broadcast({ hello: true })).toEqual(unsent)
    const socket = connectWithoutAuth(client, sockets)
    const pending = client.broadcast({ hello: true })
    expect(socket.sent.at(-1)).toEqual({
      op: 6,
      d: {
        requestType: "BroadcastCustomEvent",
        requestId: "1",
        requestData: { eventData: { hello: true } },
      },
    })
    socket.receive(7, {
      requestType: "BroadcastCustomEvent",
      requestId: "1",
      requestStatus: { result: true, code: 100 },
    })
    expect(await pending).toEqual({ ok: true, data: {} })
    client.disconnect()
    expect(await client.broadcast({ hello: true })).toEqual(unsent)
    expect(client.getSnapshot()).toEqual({ state: "idle" })
  })

  test("settles requests with their own response", async () => {
    const { client, sockets } = setup()
    const socket = connectWithoutAuth(client, sockets)
    const first = client.request("GetStreamStatus")
    const second = client.request("GetRecordStatus")
    expect(socket.sent.at(-1)?.d).toEqual({
      requestType: "GetRecordStatus",
      requestId: "2",
    })
    socket.receive(7, {
      requestType: "GetRecordStatus",
      requestId: "2",
      requestStatus: { result: false, code: 207 },
    })
    socket.receive(7, {
      requestType: "GetStreamStatus",
      requestId: "1",
      requestStatus: { result: true, code: 100 },
      responseData: { outputActive: true },
    })
    expect(await first).toEqual({ ok: true, data: { outputActive: true } })
    expect(await second).toEqual({ ok: false, code: 207 })
    client.disconnect()
  })

  test("settles pending requests when the connection drops", async () => {
    const { client, sockets } = setup()
    const socket = connectWithoutAuth(client, sockets)
    const pending = client.request("GetStreamStatus")
    socket.drop()
    expect(await pending).toEqual({ ok: false, code: null })
    client.disconnect()
  })

  test("only forwards custom events and survives malformed frames", () => {
    const { client, sockets } = setup()
    const events: unknown[] = []
    client.onCustomEvent((data) => events.push(data))
    const socket = connectWithoutAuth(client, sockets)
    socket.receiveRaw("{nope")
    socket.receiveRaw("null")
    socket.receiveRaw(new ArrayBuffer(2))
    socket.receive(5, { eventType: "ExitStarted" })
    socket.receive(5, { eventType: "CustomEvent", eventData: "text" })
    socket.receive(5, { eventType: "CustomEvent", eventData: { id: 1 } })
    expect(events).toEqual([{ id: 1 }])
    client.disconnect()
  })

  test("reuses the connection for the same endpoint and replaces it otherwise", () => {
    const { client, sockets } = setup()
    const first = connectWithoutAuth(client, sockets)
    client.connect({ ...ENDPOINT })
    expect(sockets).toHaveLength(1)
    client.connect({ ...ENDPOINT, port: 4456 })
    expect(first.closed).toBe(true)
    expect(sockets).toHaveLength(2)
    first.receive(2, {})
    expect(client.getSnapshot()).toEqual({ state: "connecting" })
    client.disconnect()
  })
})

describe("ObsClient reconnection", () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  test("backs off and recovers", () => {
    const { client, sockets } = setup()
    client.connect(ENDPOINT)
    sockets[0]!.drop()
    expect(client.getSnapshot()).toEqual({ state: "reconnecting" })

    jest.advanceTimersByTime(1_000)
    expect(sockets).toHaveLength(2)
    sockets[1]!.drop()
    jest.advanceTimersByTime(1_999)
    expect(sockets).toHaveLength(2)
    jest.advanceTimersByTime(1)
    expect(sockets).toHaveLength(3)

    sockets[2]!.receive(0, { rpcVersion: 1 })
    sockets[2]!.receive(2, {})
    expect(client.getSnapshot()).toEqual({ state: "connected" })

    sockets[2]!.drop()
    jest.advanceTimersByTime(1_000)
    expect(sockets).toHaveLength(4)
    client.disconnect()
  })

  test("retries when the handshake stalls", () => {
    const { client, sockets } = setup()
    client.connect(ENDPOINT)
    jest.advanceTimersByTime(10_000)
    expect(sockets[0]!.closed).toBe(true)
    expect(client.getSnapshot()).toEqual({ state: "reconnecting" })
    client.disconnect()
  })

  test("stops retrying once disconnected", () => {
    const { client, sockets } = setup()
    client.connect(ENDPOINT)
    sockets[0]!.drop()
    client.disconnect()
    jest.advanceTimersByTime(60_000)
    expect(sockets).toHaveLength(1)
    expect(client.getSnapshot()).toEqual({ state: "idle" })
  })
})
