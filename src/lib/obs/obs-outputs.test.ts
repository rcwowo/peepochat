import { afterEach, describe, expect, jest, test } from "bun:test"

import type { ObsClient, ObsRequestResult } from "@/lib/obs/obs-client"
import {
  INACTIVE_OBS_OUTPUTS,
  isObsLive,
  ObsOutputTracker,
} from "@/lib/obs/obs-outputs"

type Listener = (type: string, data: Record<string, unknown>) => void

function setup() {
  let emit: Listener = () => undefined
  let changes = 0
  const requests: {
    type: string
    resolve: (result: ObsRequestResult) => void
  }[] = []
  const tracker = new ObsOutputTracker(
    {
      onEvent: (listener: Listener) => {
        emit = listener
        return () => undefined
      },
      request: (type: string) =>
        new Promise<ObsRequestResult>((resolve) => {
          requests.push({ type, resolve })
        }),
    } as unknown as ObsClient,
    () => {
      changes += 1
    }
  )

  return {
    tracker,
    requests,
    get changes() {
      return changes
    },
    stream: (state: string) =>
      emit("StreamStateChanged", {
        outputActive: false,
        outputState: `OBS_WEBSOCKET_OUTPUT_${state}`,
      }),
    record: (state: string) =>
      emit("RecordStateChanged", {
        outputActive: false,
        outputState: `OBS_WEBSOCKET_OUTPUT_${state}`,
      }),
    emit: (type: string, data: Record<string, unknown>) => emit(type, data),
    async respond(type: string, result: ObsRequestResult) {
      const index = requests.findIndex((request) => request.type === type)
      requests.splice(index, 1)[0]!.resolve(result)
      await Promise.resolve()
      await Promise.resolve()
    },
  }
}

const ok = (data: Record<string, unknown>): ObsRequestResult => ({
  ok: true,
  data,
})
const NOT_READY: ObsRequestResult = { ok: false, code: 207 }

afterEach(() => {
  jest.useRealTimers()
})

describe("ObsOutputTracker", () => {
  test("picks up outputs that were running before it connected", async () => {
    const obs = setup()
    obs.tracker.setConnected(true)
    await obs.respond(
      "GetStreamStatus",
      ok({ outputActive: true, outputReconnecting: false })
    )
    await obs.respond(
      "GetRecordStatus",
      ok({ outputActive: true, outputPaused: true })
    )
    expect(obs.tracker.getSnapshot()).toEqual({
      stream: "active",
      record: "paused",
    })
  })

  test("follows a stream through reconnects", () => {
    const obs = setup()
    obs.tracker.setConnected(true)
    const seen = [
      "STARTING",
      "STARTED",
      "RECONNECTING",
      "RECONNECTED",
      "STOPPING",
      "STOPPED",
    ].map((state) => {
      obs.stream(state)
      return obs.tracker.getSnapshot().stream
    })
    expect(seen).toEqual([
      "inactive",
      "active",
      "reconnecting",
      "active",
      "active",
      "inactive",
    ])
    expect(obs.tracker.getSnapshot().record).toBe("inactive")
  })

  test("follows a recording through pauses", () => {
    const obs = setup()
    obs.tracker.setConnected(true)
    const seen = [
      "STARTING",
      "STARTED",
      "PAUSED",
      "RESUMED",
      "STOPPING",
      "STOPPED",
    ].map((state) => {
      obs.record(state)
      return obs.tracker.getSnapshot().record
    })
    expect(seen).toEqual([
      "inactive",
      "active",
      "paused",
      "active",
      "active",
      "inactive",
    ])
  })

  test("trusts events over a response that was already on its way", async () => {
    const obs = setup()
    obs.tracker.setConnected(true)
    obs.stream("STARTED")
    obs.record("STOPPING")
    await obs.respond("GetStreamStatus", ok({ outputActive: false }))
    await obs.respond("GetRecordStatus", ok({ outputActive: true }))
    expect(obs.tracker.getSnapshot()).toEqual({
      stream: "active",
      record: "active",
    })
  })

  test("resets when the connection drops and ignores late responses", async () => {
    const obs = setup()
    obs.tracker.setConnected(true)
    obs.stream("STARTED")
    obs.tracker.setConnected(false)
    expect(obs.tracker.getSnapshot()).toEqual(INACTIVE_OBS_OUTPUTS)
    obs.tracker.setConnected(true)
    await obs.respond("GetRecordStatus", ok({ outputActive: true }))
    expect(obs.tracker.getSnapshot()).toEqual(INACTIVE_OBS_OUTPUTS)
  })

  test("tries again while OBS isn't ready", async () => {
    jest.useFakeTimers()
    const obs = setup()
    obs.tracker.setConnected(true)
    await obs.respond("GetStreamStatus", NOT_READY)
    await obs.respond("GetRecordStatus", { ok: false, code: 500 })
    expect(obs.requests).toHaveLength(0)
    jest.advanceTimersByTime(2_000)
    expect(obs.requests.map((request) => request.type)).toEqual([
      "GetStreamStatus",
    ])
    await obs.respond("GetStreamStatus", ok({ outputActive: true }))
    expect(obs.tracker.getSnapshot().stream).toBe("active")
  })

  test("ignores unrelated and malformed data", async () => {
    const obs = setup()
    obs.stream("STARTED")
    obs.tracker.setConnected(true)
    obs.emit("ReplayBufferStateChanged", {
      outputState: "OBS_WEBSOCKET_OUTPUT_STARTED",
    })
    obs.emit("StreamStateChanged", {})
    obs.stream("toString")
    obs.emit("StreamStateChanged", { outputState: "constructor" })
    await obs.respond("GetStreamStatus", ok({ outputActive: "yes" }))
    expect(obs.tracker.getSnapshot()).toEqual(INACTIVE_OBS_OUTPUTS)
    expect(obs.changes).toBe(0)
  })
})

describe("isObsLive", () => {
  test("covers streaming, reconnecting, and recording", () => {
    const live = (
      stream: "inactive" | "active" | "reconnecting",
      record: "inactive" | "active" | "paused"
    ) => isObsLive({ stream, record })
    expect(live("inactive", "inactive")).toBe(false)
    expect(live("inactive", "paused")).toBe(false)
    expect(live("inactive", "active")).toBe(true)
    expect(live("active", "inactive")).toBe(true)
    expect(live("reconnecting", "paused")).toBe(true)
  })
})
