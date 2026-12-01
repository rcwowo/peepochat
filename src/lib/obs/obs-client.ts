import { z } from "zod"

import {
  buildObsUrl,
  isValidObsHost,
  isValidObsPort,
  obsEndpointsEqual,
  type ObsEndpoint,
} from "@/lib/obs/obs-endpoint"

const OBS_RPC_VERSION = 1
const OBS_SUBPROTOCOL = "obswebsocket.json"

export const OBS_EVENT_SUBSCRIPTION_GENERAL = 1 << 0
export const OBS_EVENT_SUBSCRIPTION_OUTPUTS = 1 << 6
export const OBS_REQUEST_STATUS_NOT_READY = 207

const OP_HELLO = 0
const OP_IDENTIFY = 1
const OP_IDENTIFIED = 2
const OP_EVENT = 5
const OP_REQUEST = 6
const OP_REQUEST_RESPONSE = 7

const CLOSE_AUTHENTICATION_FAILED = 4009
const CLOSE_UNSUPPORTED_RPC_VERSION = 4010
const CLOSE_SESSION_INVALIDATED = 4011

const HANDSHAKE_TIMEOUT_MS = 10_000
const RECONNECT_BASE_DELAY_MS = 1_000
const RECONNECT_MAX_DELAY_MS = 15_000

const frameSchema = z.object({
  op: z.number(),
  d: z.record(z.string(), z.unknown()),
})

const helloSchema = z.object({
  authentication: z
    .object({ challenge: z.string(), salt: z.string() })
    .optional(),
})

const eventSchema = z.object({
  eventType: z.string(),
  eventData: z.record(z.string(), z.unknown()).default({}),
})

const requestResponseSchema = z.object({
  requestType: z.string(),
  requestId: z.string(),
  responseData: z.record(z.string(), z.unknown()).nullish(),
  requestStatus: z.object({
    result: z.boolean(),
    code: z.number(),
    comment: z.string().optional(),
  }),
})

export type ObsFailureReason =
  | "authentication"
  | "unsupported-version"
  | "kicked"
  | "invalid-endpoint"
  | "insecure-context"

export type ObsClientStatus =
  | { state: "idle" }
  | { state: "connecting" }
  | { state: "connected" }
  | { state: "reconnecting" }
  | { state: "failed"; reason: ObsFailureReason }

export type ObsEventListener = (
  eventType: string,
  eventData: Record<string, unknown>
) => void

export type ObsRequestResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; code: number | null }

type ObsSocket = Pick<WebSocket, "send" | "close" | "onmessage" | "onclose"> & {
  readonly readyState: number
}

export type ObsClientOptions = {
  eventSubscriptions?: number
  createSocket?: (url: string, protocol: string) => ObsSocket
}

const REQUEST_NOT_SENT: ObsRequestResult = { ok: false, code: null }
const IDLE: ObsClientStatus = { state: "idle" }
const SOCKET_OPEN = 1

async function sha256Base64(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  )
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
}

export async function createObsAuthentication(
  password: string,
  salt: string,
  challenge: string
): Promise<string> {
  const secret = await sha256Base64(password + salt)
  return sha256Base64(secret + challenge)
}

export class ObsClient {
  private readonly createSocket: NonNullable<ObsClientOptions["createSocket"]>
  private readonly eventSubscriptions: number
  private readonly statusListeners = new Set<() => void>()
  private readonly eventListeners = new Set<ObsEventListener>()
  private readonly pendingRequests = new Map<
    string,
    (result: ObsRequestResult) => void
  >()
  private status: ObsClientStatus = IDLE
  private endpoint: ObsEndpoint | null = null
  private socket: ObsSocket | null = null
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempts = 0
  private requestCount = 0

  constructor(options: ObsClientOptions = {}) {
    this.eventSubscriptions =
      options.eventSubscriptions ?? OBS_EVENT_SUBSCRIPTION_GENERAL
    this.createSocket =
      options.createSocket ?? ((url, protocol) => new WebSocket(url, protocol))
  }

  subscribe = (listener: () => void) => {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  getSnapshot = (): ObsClientStatus => this.status

  onEvent(listener: ObsEventListener) {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  onCustomEvent(listener: (data: Record<string, unknown>) => void) {
    return this.onEvent((eventType, eventData) => {
      if (eventType === "CustomEvent") {
        listener(eventData)
      }
    })
  }

  connect(endpoint: ObsEndpoint) {
    if (
      this.endpoint &&
      obsEndpointsEqual(this.endpoint, endpoint) &&
      this.status.state !== "idle" &&
      this.status.state !== "failed"
    ) {
      return
    }

    this.teardown()
    this.endpoint = { ...endpoint }
    this.reconnectAttempts = 0

    if (!isValidObsHost(endpoint.host) || !isValidObsPort(endpoint.port)) {
      this.fail("invalid-endpoint")
      return
    }

    this.setStatus({ state: "connecting" })
    this.open()
  }

  disconnect() {
    this.teardown()
    this.endpoint = null
    this.reconnectAttempts = 0
    this.setStatus(IDLE)
  }

  broadcast(eventData: Record<string, unknown>): Promise<ObsRequestResult> {
    return this.request("BroadcastCustomEvent", { eventData })
  }

  request(
    requestType: string,
    requestData?: Record<string, unknown>
  ): Promise<ObsRequestResult> {
    const socket = this.socket
    if (
      this.status.state !== "connected" ||
      !socket ||
      socket.readyState !== SOCKET_OPEN
    ) {
      return Promise.resolve(REQUEST_NOT_SENT)
    }

    this.requestCount += 1
    const requestId = String(this.requestCount)
    return new Promise((resolve) => {
      this.pendingRequests.set(requestId, resolve)
      const sent = this.sendFrame(socket, OP_REQUEST, {
        requestType,
        requestId,
        ...(requestData ? { requestData } : {}),
      })
      if (!sent) {
        this.settleRequest(requestId, REQUEST_NOT_SENT)
      }
    })
  }

  private settleRequest(requestId: string, result: ObsRequestResult) {
    const resolve = this.pendingRequests.get(requestId)
    this.pendingRequests.delete(requestId)
    resolve?.(result)
  }

  private open() {
    const endpoint = this.endpoint
    if (!endpoint) {
      return
    }

    let socket: ObsSocket
    try {
      socket = this.createSocket(
        buildObsUrl(endpoint.host, endpoint.port),
        OBS_SUBPROTOCOL
      )
    } catch (error) {
      this.fail(
        error instanceof DOMException && error.name === "SecurityError"
          ? "insecure-context"
          : "invalid-endpoint"
      )
      return
    }

    this.socket = socket
    socket.onmessage = (event) => this.handleMessage(socket, event.data)
    socket.onclose = (event) => this.handleClose(socket, event.code)
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null
      if (this.socket === socket) {
        this.dropSocket()
        this.scheduleReconnect()
      }
    }, HANDSHAKE_TIMEOUT_MS)
  }

  private handleMessage(socket: ObsSocket, raw: unknown) {
    if (this.socket !== socket || typeof raw !== "string") {
      return
    }

    let decoded: unknown
    try {
      decoded = JSON.parse(raw)
    } catch {
      return
    }

    const frame = frameSchema.safeParse(decoded)
    if (!frame.success) {
      return
    }

    const { op, d } = frame.data
    switch (op) {
      case OP_HELLO:
        void this.identify(socket, d)
        return
      case OP_IDENTIFIED:
        this.clearHandshakeTimer()
        this.reconnectAttempts = 0
        this.setStatus({ state: "connected" })
        return
      case OP_EVENT: {
        const event = eventSchema.safeParse(d)
        if (event.success) {
          this.emitEvent(event.data.eventType, event.data.eventData)
        }
        return
      }
      case OP_REQUEST_RESPONSE: {
        const response = requestResponseSchema.safeParse(d)
        if (!response.success) {
          return
        }
        const { requestId, requestType, requestStatus, responseData } =
          response.data
        if (requestStatus.result) {
          this.settleRequest(requestId, { ok: true, data: responseData ?? {} })
          return
        }
        if (requestStatus.code !== OBS_REQUEST_STATUS_NOT_READY) {
          console.error(`OBS rejected ${requestType}`, requestStatus)
        }
        this.settleRequest(requestId, { ok: false, code: requestStatus.code })
        return
      }
    }
  }

  private async identify(socket: ObsSocket, payload: Record<string, unknown>) {
    const hello = helloSchema.safeParse(payload)
    const endpoint = this.endpoint
    if (!hello.success || !endpoint) {
      this.dropSocket()
      this.scheduleReconnect()
      return
    }

    const identify: Record<string, unknown> = {
      rpcVersion: OBS_RPC_VERSION,
      eventSubscriptions: this.eventSubscriptions,
    }

    const challenge = hello.data.authentication
    if (challenge) {
      if (!endpoint.password) {
        this.fail("authentication")
        return
      }
      if (!globalThis.crypto?.subtle) {
        this.fail("insecure-context")
        return
      }

      const authentication = await createObsAuthentication(
        endpoint.password,
        challenge.salt,
        challenge.challenge
      )
      if (this.socket !== socket) {
        return
      }
      identify.authentication = authentication
    }

    this.sendFrame(socket, OP_IDENTIFY, identify)
  }

  private handleClose(socket: ObsSocket, code: number) {
    if (this.socket !== socket) {
      return
    }

    this.dropSocket()
    switch (code) {
      case CLOSE_AUTHENTICATION_FAILED:
        this.fail("authentication")
        return
      case CLOSE_UNSUPPORTED_RPC_VERSION:
        this.fail("unsupported-version")
        return
      case CLOSE_SESSION_INVALIDATED:
        this.fail("kicked")
        return
      default:
        this.scheduleReconnect()
    }
  }

  private scheduleReconnect() {
    if (!this.endpoint || this.reconnectTimer !== null) {
      return
    }

    const delay = Math.min(
      RECONNECT_MAX_DELAY_MS,
      RECONNECT_BASE_DELAY_MS * 2 ** this.reconnectAttempts
    )
    this.reconnectAttempts += 1
    this.setStatus({ state: "reconnecting" })
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.open()
    }, delay)
  }

  private fail(reason: ObsFailureReason) {
    this.teardown()
    this.setStatus({ state: "failed", reason })
  }

  private teardown() {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.dropSocket()
  }

  private dropSocket() {
    this.clearHandshakeTimer()
    const socket = this.socket
    this.socket = null
    for (const requestId of [...this.pendingRequests.keys()]) {
      this.settleRequest(requestId, REQUEST_NOT_SENT)
    }
    if (!socket) {
      return
    }

    socket.onmessage = null
    socket.onclose = null
    try {
      socket.close()
    } catch {
      return
    }
  }

  private clearHandshakeTimer() {
    if (this.handshakeTimer !== null) {
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = null
    }
  }

  private sendFrame(
    socket: ObsSocket,
    op: number,
    d: Record<string, unknown>
  ): boolean {
    try {
      socket.send(JSON.stringify({ op, d }))
      return true
    } catch (error) {
      console.error("Failed to send a message to OBS", error)
      return false
    }
  }

  private emitEvent(eventType: string, eventData: Record<string, unknown>) {
    for (const listener of this.eventListeners) {
      try {
        listener(eventType, eventData)
      } catch (error) {
        console.error("OBS event listener failed", error)
      }
    }
  }

  private setStatus(status: ObsClientStatus) {
    if (
      status.state === this.status.state &&
      (status.state !== "failed" ||
        (this.status.state === "failed" &&
          this.status.reason === status.reason))
    ) {
      return
    }

    this.status = status
    for (const listener of this.statusListeners) {
      listener()
    }
  }
}
