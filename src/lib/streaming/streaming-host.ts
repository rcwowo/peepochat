import {
  OBS_EVENT_SUBSCRIPTION_GENERAL,
  OBS_EVENT_SUBSCRIPTION_OUTPUTS,
  OBS_REQUEST_STATUS_NOT_READY,
  ObsClient,
  type ObsFailureReason,
} from "@/lib/obs/obs-client"
import {
  INACTIVE_OBS_OUTPUTS,
  ObsOutputTracker,
  type ObsOutputs,
} from "@/lib/obs/obs-outputs"
import { obsEndpointsEqual, type ObsEndpoint } from "@/lib/obs/obs-endpoint"
import { ChatOverlayRelay } from "@/lib/streaming/chat-overlay-relay"
import {
  createEnvelope,
  parseEnvelope,
  type ProtocolMessage,
} from "@/lib/streaming/protocol"
import { createDefaultStreamingConfig } from "@/lib/streaming/streaming-config"

const STREAMING_HOST_LOCK = "peepochat::streaming-host"
const PRESENCE_CHECK_INTERVAL_MS = 10_000
const RESYNC_DELAY_MS = 2_000

export type StreamingHostState =
  | "disabled"
  | "standby"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed"

export type StreamingHostStatus = {
  state: StreamingHostState
  failure: ObsFailureReason | null
  overlayCount: number
  outputs: ObsOutputs
}

type LockManagerLike = Pick<LockManager, "request">

export type StreamingHostOptions = {
  client?: ObsClient
  hostId?: string
  locks?: LockManagerLike | null
}

function getNavigatorLocks(): LockManagerLike | null {
  return typeof navigator !== "undefined" && navigator.locks
    ? navigator.locks
    : null
}

export class StreamingHost {
  readonly relay: ChatOverlayRelay
  private readonly client: ObsClient
  private readonly outputs: ObsOutputTracker
  private readonly hostId: string
  private readonly locks: LockManagerLike | null
  private readonly listeners = new Set<() => void>()
  private endpoint: ObsEndpoint | null = null
  private lockController: AbortController | null = null
  private holdsLock = false
  private presenceTimer: ReturnType<typeof setInterval> | null = null
  private resyncTimer: ReturnType<typeof setTimeout> | null = null
  private status: StreamingHostStatus = {
    state: "disabled",
    failure: null,
    overlayCount: 0,
    outputs: INACTIVE_OBS_OUTPUTS,
  }

  constructor(options: StreamingHostOptions = {}) {
    this.client =
      options.client ??
      new ObsClient({
        eventSubscriptions:
          OBS_EVENT_SUBSCRIPTION_GENERAL | OBS_EVENT_SUBSCRIPTION_OUTPUTS,
      })
    this.outputs = new ObsOutputTracker(this.client, () => this.refreshStatus())
    this.hostId = options.hostId ?? crypto.randomUUID()
    this.locks =
      options.locks === undefined ? getNavigatorLocks() : options.locks
    this.relay = new ChatOverlayRelay({
      hostId: this.hostId,
      config: createDefaultStreamingConfig().chatOverlay,
      channelLogin: "",
      send: (message) => void this.send(message),
      onPresenceChange: () => this.refreshStatus(),
    })
    this.client.subscribe(() => {
      const connected = this.client.getSnapshot().state === "connected"
      if (!connected) {
        this.cancelResync()
      }
      this.outputs.setConnected(connected)
      this.relay.setConnected(connected)
      this.refreshStatus()
    })
    this.client.onCustomEvent((data) => {
      const envelope = parseEnvelope(data)
      if (envelope) {
        this.relay.handleEnvelope(envelope)
      }
    })
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): StreamingHostStatus => this.status

  start(endpoint: ObsEndpoint) {
    const unchanged =
      this.endpoint !== null && obsEndpointsEqual(this.endpoint, endpoint)
    this.endpoint = endpoint
    if (!this.lockController) {
      this.acquireLock()
    } else if (this.holdsLock && !unchanged) {
      this.client.connect(endpoint)
    }
    this.refreshStatus()
  }

  retry() {
    if (this.holdsLock && this.endpoint) {
      this.client.disconnect()
      this.client.connect(this.endpoint)
    }
  }

  stop() {
    this.endpoint = null
    this.lockController?.abort()
    this.lockController = null
    this.holdsLock = false
    if (this.presenceTimer !== null) {
      clearInterval(this.presenceTimer)
      this.presenceTimer = null
    }
    this.client.disconnect()
    this.relay.reset()
    this.refreshStatus()
  }

  private async send(message: ProtocolMessage) {
    const result = await this.client.broadcast(
      createEnvelope(this.hostId, message)
    )
    if (
      !result.ok &&
      result.code === OBS_REQUEST_STATUS_NOT_READY &&
      this.resyncTimer === null &&
      this.client.getSnapshot().state === "connected"
    ) {
      this.resyncTimer = setTimeout(() => {
        this.resyncTimer = null
        this.relay.resync()
      }, RESYNC_DELAY_MS)
    }
  }

  private cancelResync() {
    if (this.resyncTimer !== null) {
      clearTimeout(this.resyncTimer)
      this.resyncTimer = null
    }
  }

  private acquireLock() {
    const controller = new AbortController()
    const { signal } = controller
    this.lockController = controller

    const locks = this.locks
    if (!locks) {
      this.activate()
      return
    }

    void locks
      .request(STREAMING_HOST_LOCK, { signal }, () => {
        if (signal.aborted) {
          return
        }
        this.activate()
        return new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true })
        })
      })
      .catch((error: unknown) => {
        if (signal.aborted) {
          return
        }
        console.error("Failed to acquire the streaming lock", error)
        this.activate()
      })
  }

  private activate() {
    if (!this.endpoint || this.holdsLock) {
      return
    }
    this.holdsLock = true
    this.presenceTimer = setInterval(
      () => this.relay.prunePresence(),
      PRESENCE_CHECK_INTERVAL_MS
    )
    this.client.connect(this.endpoint)
    this.refreshStatus()
  }

  private refreshStatus() {
    const next = this.computeStatus()
    if (
      next.state === this.status.state &&
      next.failure === this.status.failure &&
      next.overlayCount === this.status.overlayCount &&
      next.outputs === this.status.outputs
    ) {
      return
    }

    this.status = next
    for (const listener of this.listeners) {
      listener()
    }
  }

  private computeStatus(): StreamingHostStatus {
    const base = {
      failure: null,
      overlayCount: this.relay.overlayCount,
      outputs: this.outputs.getSnapshot(),
    }
    if (!this.endpoint) {
      return { ...base, state: "disabled" }
    }
    if (!this.holdsLock) {
      return { ...base, state: "standby" }
    }

    const client = this.client.getSnapshot()
    if (client.state === "failed") {
      return { ...base, state: "failed", failure: client.reason }
    }
    return {
      ...base,
      state: client.state === "idle" ? "connecting" : client.state,
    }
  }
}
