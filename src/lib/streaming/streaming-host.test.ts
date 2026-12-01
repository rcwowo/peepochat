import { afterEach, describe, expect, jest, test } from "bun:test"

import { createFakeChatMessageForTest } from "@/test/streaming"
import { ObsClient } from "@/lib/obs/obs-client"
import type { ObsEndpoint } from "@/lib/obs/obs-endpoint"
import { StreamingHost } from "@/lib/streaming/streaming-host"

const OBS: ObsEndpoint = {
  host: "127.0.0.1",
  port: 4455,
  password: "",
}

class FakeLocks {
  private holder: Promise<void> = Promise.resolve()

  request = ((_name: string, options: LockOptions, callback: () => unknown) => {
    const { signal } = options
    const aborted = new Promise<never>((_, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")))
    })
    aborted.catch(() => undefined)
    const turn = this.holder
    const run = Promise.race([turn, aborted]).then(() => callback())
    this.holder = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }) as LockManager["request"]
}

function setup(locks: FakeLocks | null) {
  const urls: string[] = []
  const sockets: { close: () => void; onmessage: WebSocket["onmessage"] }[] = []
  const sent: unknown[] = []
  const client = new ObsClient({
    createSocket: (url) => {
      urls.push(url)
      const socket = {
        readyState: 1,
        send: (data: unknown) => sent.push(JSON.parse(String(data))),
        close: () => undefined,
        onclose: null,
        onmessage: null as WebSocket["onmessage"],
      }
      sockets.push(socket)
      return socket
    },
  })
  const host = new StreamingHost({ client, locks })
  host.relay.setChannel("streamer")
  const receive = (op: number, d: Record<string, unknown> = {}) =>
    sockets
      .at(-1)!
      .onmessage?.call(
        {} as WebSocket,
        { data: JSON.stringify({ op, d }) } as MessageEvent
      )
  return { host, urls, sent, receive }
}

async function settle() {
  await Bun.sleep(2)
}

afterEach(() => {
  jest.useRealTimers()
})

describe("StreamingHost", () => {
  test("does nothing while disabled", () => {
    const { host, urls } = setup(null)
    host.stop()
    expect(host.getSnapshot().state).toBe("disabled")
    expect(urls).toEqual([])
  })

  test("announces itself once connected", () => {
    const { host, sent, receive } = setup(null)
    host.start(OBS)
    expect(host.getSnapshot().state).toBe("connecting")
    receive(0)
    receive(2)
    expect(host.getSnapshot().state).toBe("connected")
    expect(sent.at(-1)).toMatchObject({
      op: 6,
      d: {
        requestType: "BroadcastCustomEvent",
        requestData: {
          eventData: { origin: "peepochat", type: "chat-overlay.snapshot" },
        },
      },
    })
    host.stop()
    expect(host.getSnapshot().state).toBe("disabled")
  })

  test("forgets messages when it's turned off", () => {
    const { host, sent, receive } = setup(null)
    host.start(OBS)
    receive(0)
    receive(2)
    host.relay.handleChatMessage(createFakeChatMessageForTest("a"), {
      badges: [],
      memberBadge: null,
      sourceChannel: null,
    })
    host.stop()
    host.start(OBS)
    receive(0)
    receive(2)
    expect(sent.at(-1)).toMatchObject({
      d: { requestData: { eventData: { data: { messages: [] } } } },
    })
    host.stop()
  })

  test("reconnects when the endpoint changes", () => {
    const { host, urls } = setup(null)
    host.start(OBS)
    host.start({ ...OBS })
    host.start({ ...OBS, port: 4456 })
    expect(urls).toEqual(["ws://127.0.0.1:4455", "ws://127.0.0.1:4456"])
    host.stop()
  })

  test("only connects from one tab and hands over when it closes", async () => {
    const locks = new FakeLocks()
    const first = setup(locks)
    const second = setup(locks)
    first.host.start(OBS)
    second.host.start(OBS)
    await settle()
    expect(first.host.getSnapshot().state).toBe("connecting")
    expect(second.host.getSnapshot().state).toBe("standby")
    expect(second.urls).toEqual([])

    first.host.stop()
    await settle()
    expect(second.host.getSnapshot().state).toBe("connecting")
    second.host.stop()
  })

  test("can be stopped and restarted before the lock is granted", async () => {
    const { host, urls } = setup(new FakeLocks())
    host.start(OBS)
    host.stop()
    host.start(OBS)
    await settle()
    expect(host.getSnapshot().state).toBe("connecting")
    expect(urls).toHaveLength(1)
    host.stop()
  })

  test("resends everything after OBS rejects a message", async () => {
    jest.useFakeTimers()
    const { host, sent, receive } = setup(null)
    host.start(OBS)
    receive(0)
    receive(2)
    const snapshots = () =>
      sent.filter((frame) =>
        JSON.stringify(frame).includes("chat-overlay.snapshot")
      )
    expect(snapshots()).toHaveLength(1)

    host.relay.handleModeration({ kind: "clear", channel: "streamer" })
    const request = sent.at(-1) as { d: { requestId: string } }
    receive(7, {
      requestType: "BroadcastCustomEvent",
      requestId: request.d.requestId,
      requestStatus: { result: false, code: 207 },
    })
    await Promise.resolve()
    await Promise.resolve()
    jest.advanceTimersByTime(2_000)
    expect(snapshots()).toHaveLength(2)
    host.stop()
  })

  test("reports OBS outputs only while connected", () => {
    const { host, receive } = setup(null)
    host.start(OBS)
    receive(0)
    receive(2)
    receive(5, {
      eventType: "StreamStateChanged",
      eventData: {
        outputActive: true,
        outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
      },
    })
    expect(host.getSnapshot().outputs.stream).toBe("active")
    host.stop()
    expect(host.getSnapshot().outputs.stream).toBe("inactive")
  })
})
