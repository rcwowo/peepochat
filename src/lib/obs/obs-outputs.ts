import { z } from "zod"

import {
  OBS_REQUEST_STATUS_NOT_READY,
  type ObsClient,
} from "@/lib/obs/obs-client"

const RETRY_DELAY_MS = 2_000

export type ObsStreamState = "inactive" | "active" | "reconnecting"
export type ObsRecordState = "inactive" | "active" | "paused"

export type ObsOutputs = {
  stream: ObsStreamState
  record: ObsRecordState
}

export const INACTIVE_OBS_OUTPUTS: ObsOutputs = {
  stream: "inactive",
  record: "inactive",
}

const STREAM_STATES = new Map<string, ObsStreamState>([
  ["OBS_WEBSOCKET_OUTPUT_STARTED", "active"],
  ["OBS_WEBSOCKET_OUTPUT_RECONNECTED", "active"],
  ["OBS_WEBSOCKET_OUTPUT_RECONNECTING", "reconnecting"],
  ["OBS_WEBSOCKET_OUTPUT_STOPPED", "inactive"],
])

const RECORD_STATES = new Map<string, ObsRecordState>([
  ["OBS_WEBSOCKET_OUTPUT_STARTED", "active"],
  ["OBS_WEBSOCKET_OUTPUT_RESUMED", "active"],
  ["OBS_WEBSOCKET_OUTPUT_PAUSED", "paused"],
  ["OBS_WEBSOCKET_OUTPUT_STOPPED", "inactive"],
])

const outputEventSchema = z.object({ outputState: z.string() })

const streamStatusSchema = z.object({
  outputActive: z.boolean(),
  outputReconnecting: z.boolean().catch(false),
})

const recordStatusSchema = z.object({
  outputActive: z.boolean(),
  outputPaused: z.boolean().catch(false),
})

export function isObsLive(outputs: ObsOutputs): boolean {
  return outputs.stream !== "inactive" || outputs.record === "active"
}

function readOutputEvent(
  eventType: string,
  eventData: Record<string, unknown>
): Partial<ObsOutputs> | null {
  const event = outputEventSchema.safeParse(eventData)
  if (!event.success) {
    return null
  }

  if (eventType === "StreamStateChanged") {
    const stream = STREAM_STATES.get(event.data.outputState)
    return stream ? { stream } : null
  }
  if (eventType === "RecordStateChanged") {
    const record = RECORD_STATES.get(event.data.outputState)
    return record ? { record } : null
  }
  return null
}

function readStreamStatus(data: unknown): Partial<ObsOutputs> | null {
  const status = streamStatusSchema.safeParse(data)
  if (!status.success) {
    return null
  }
  const { outputActive, outputReconnecting } = status.data
  if (outputReconnecting) {
    return { stream: "reconnecting" }
  }
  return { stream: outputActive ? "active" : "inactive" }
}

function readRecordStatus(data: unknown): Partial<ObsOutputs> | null {
  const status = recordStatusSchema.safeParse(data)
  if (!status.success) {
    return null
  }
  const { outputActive, outputPaused } = status.data
  if (!outputActive) {
    return { record: "inactive" }
  }
  return { record: outputPaused ? "paused" : "active" }
}

const STATUS_REQUESTS = [
  { key: "stream", requestType: "GetStreamStatus", read: readStreamStatus },
  { key: "record", requestType: "GetRecordStatus", read: readRecordStatus },
] as const

export class ObsOutputTracker {
  private readonly client: ObsClient
  private readonly onChange: () => void
  private outputs = INACTIVE_OBS_OUTPUTS
  private connected = false
  private session = 0
  private readonly knownKeys = new Set<keyof ObsOutputs>()
  private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>()

  constructor(client: ObsClient, onChange: () => void) {
    this.client = client
    this.onChange = onChange
    client.onEvent((eventType, eventData) => {
      const patch = readOutputEvent(eventType, eventData)
      if (patch) {
        this.apply(patch)
      }
    })
  }

  getSnapshot = (): ObsOutputs => this.outputs

  setConnected(connected: boolean) {
    if (this.connected === connected) {
      return
    }
    this.connected = connected
    this.session += 1
    this.knownKeys.clear()
    for (const timer of this.retryTimers) {
      clearTimeout(timer)
    }
    this.retryTimers.clear()
    this.setOutputs(INACTIVE_OBS_OUTPUTS)

    if (connected) {
      for (const request of STATUS_REQUESTS) {
        void this.load(request, this.session)
      }
    }
  }

  private async load(
    request: (typeof STATUS_REQUESTS)[number],
    session: number
  ) {
    const result = await this.client.request(request.requestType)
    if (session !== this.session || this.knownKeys.has(request.key)) {
      return
    }

    if (result.ok) {
      const patch = request.read(result.data)
      if (patch) {
        this.apply(patch)
      }
      return
    }

    if (result.code === OBS_REQUEST_STATUS_NOT_READY) {
      const timer = setTimeout(() => {
        this.retryTimers.delete(timer)
        void this.load(request, session)
      }, RETRY_DELAY_MS)
      this.retryTimers.add(timer)
    }
  }

  private apply(patch: Partial<ObsOutputs>) {
    if (!this.connected) {
      return
    }
    for (const key of Object.keys(patch) as (keyof ObsOutputs)[]) {
      this.knownKeys.add(key)
    }
    this.setOutputs({ ...this.outputs, ...patch })
  }

  private setOutputs(outputs: ObsOutputs) {
    if (
      outputs.stream === this.outputs.stream &&
      outputs.record === this.outputs.record
    ) {
      return
    }
    this.outputs = outputs
    this.onChange()
  }
}
