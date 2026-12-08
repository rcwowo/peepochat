import {
  TwitchApiError,
  createTwitchEventSubSubscription,
  deleteTwitchEventSubSubscription,
} from "@/lib/twitch/auth/api"
import { computeReconnectDelayMs } from "@/lib/net/reconnect-backoff"

const EVENTSUB_WS_URL = "wss://eventsub.wss.twitch.tv/ws"
const RECONNECT_MIN_MS = 1_000
const RECONNECT_MAX_MS = 60_000
const STABLE_CONNECTION_MS = 10_000
const MIN_IMMEDIATE_RECONNECT_GAP_MS = 1_000
const SEEN_MESSAGE_IDS_LIMIT = 500
const SUBSCRIBE_TIMEOUT_MS = 10_000
const CREATE_CONCURRENCY = 3
const DELETE_CONCURRENCY = 3
const CREATE_RETRY_MAX = 5
const CREATE_RETRY_FALLBACK_MS = 1_000
const TRANSIENT_RETRY_MIN_MS = 2_000
const TRANSIENT_RETRY_MAX_MS = 60_000
const OWNER_TEARDOWN_MS = 0
export const MAX_EVENTSUB_SESSION_SUBSCRIPTIONS = 290

export type TwitchEventSubClientOptions = {
  maxSubscriptions?: number
  welcomeTimeoutMs?: number
  stableConnectionMs?: number
  retryMinMs?: number
  retryMaxMs?: number
  reconnectMinMs?: number
  reconnectMaxMs?: number
  random?: () => number
  now?: () => number
  createSubscription?: typeof createTwitchEventSubSubscription
  deleteSubscription?: typeof deleteTwitchEventSubSubscription
}

export type TwitchEventSubAuth = {
  accessToken: string
  clientId: string
  userId: string
  onAuthFailure?: (reason: "expired" | "scopes") => void
}

export type TwitchEventSubDesiredSubscription = {
  type: string
  version: string
  condition: Record<string, string>
  channelLogin?: string
}

export type TwitchEventSubNotification = {
  messageId: string
  messageTimestamp: string
  subscriptionType: string
  subscriptionVersion: string
  subscriptionId: string
  condition: Record<string, string>
  event: Record<string, unknown>
  channelLogin: string | null
}

export type TwitchEventSubHandlers = {
  onNotification?: (notification: TwitchEventSubNotification) => void
}

type ActiveSubscription = {
  key: string
  type: string
  version: string
  condition: Record<string, string>
  channelLogin: string | null
  helixId: string | null
  status: "pending" | "enabled" | "failed" | "rejected"
}

type SessionWelcomePayload = {
  session?: {
    id?: string
    keepalive_timeout_seconds?: number
    reconnect_url?: string | null
  }
}

type SessionReconnectPayload = {
  session?: {
    id?: string
    reconnect_url?: string | null
  }
}

type NotificationPayload = {
  subscription?: {
    id?: string
    type?: string
    version?: string
    condition?: Record<string, string>
  }
  event?: Record<string, unknown>
}

type RevocationPayload = {
  subscription?: {
    id?: string
    type?: string
    status?: string
    condition?: Record<string, string>
  }
}

type EventSubFrame = {
  metadata?: {
    message_id?: string
    message_type?: string
    message_timestamp?: string
    subscription_type?: string
    subscription_version?: string
  }
  payload?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function conditionKey(condition: Record<string, string>): string {
  return Object.keys(condition)
    .sort()
    .map((key) => `${key}=${condition[key]}`)
    .join("&")
}

function eventSubSubscriptionKey(
  type: string,
  version: string,
  condition: Record<string, string>
): string {
  return `${type}|${version}|${conditionKey(condition)}`
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function isTransientSubscriptionError(error: unknown): boolean {
  if (error instanceof TwitchApiError) {
    return error.status === 429 || error.status >= 500
  }
  return true
}

function desiredSignature(
  subscriptions: Iterable<TwitchEventSubDesiredSubscription>
): string {
  return [...subscriptions]
    .map((subscription) =>
      eventSubSubscriptionKey(
        subscription.type,
        subscription.version,
        subscription.condition
      )
    )
    .sort()
    .join("\n")
}

export class TwitchEventSubClient {
  private readonly maxSubscriptions: number
  private readonly welcomeTimeoutMs: number
  private readonly stableConnectionMs: number
  private readonly retryMinMs: number
  private readonly retryMaxMs: number
  private readonly reconnectMinMs: number
  private readonly reconnectMaxMs: number
  private readonly random: () => number
  private readonly now: () => number
  private readonly createSubscriptionFn: typeof createTwitchEventSubSubscription
  private readonly deleteSubscriptionFn: typeof deleteTwitchEventSubSubscription
  private auth: TwitchEventSubAuth | null = null
  private handlers: TwitchEventSubHandlers = {}
  private desired = new Map<string, TwitchEventSubDesiredSubscription>()
  private desiredSignature = ""
  private active = new Map<string, ActiveSubscription>()
  private socket: WebSocket | null = null
  private sessionId: string | null = null
  private keepaliveTimeoutSeconds = 10
  private lastMessageAt = 0
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null
  private welcomeTimer: ReturnType<typeof setTimeout> | null = null
  private stableConnectionTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempt = 0
  private lastImmediateReconnectAt = 0
  private transientRetryAttempt = 0
  private shouldReconnect = false
  private connectGeneration = 0
  private syncGeneration = 0
  private syncInFlight: Promise<void> | null = null
  private syncQueued = false
  private seenMessageIds = new Set<string>()
  private seenMessageIdOrder: string[] = []
  private migratingFromSocket: WebSocket | null = null
  private permissionDeniedKeys = new Set<string>()
  private ownerCount = 0
  private ownerTeardownTimer: ReturnType<typeof setTimeout> | null = null

  constructor(options: TwitchEventSubClientOptions = {}) {
    this.maxSubscriptions =
      options.maxSubscriptions ?? MAX_EVENTSUB_SESSION_SUBSCRIPTIONS
    this.welcomeTimeoutMs = options.welcomeTimeoutMs ?? SUBSCRIBE_TIMEOUT_MS
    this.stableConnectionMs = options.stableConnectionMs ?? STABLE_CONNECTION_MS
    this.retryMinMs = options.retryMinMs ?? TRANSIENT_RETRY_MIN_MS
    this.retryMaxMs = options.retryMaxMs ?? TRANSIENT_RETRY_MAX_MS
    this.reconnectMinMs = options.reconnectMinMs ?? RECONNECT_MIN_MS
    this.reconnectMaxMs = options.reconnectMaxMs ?? RECONNECT_MAX_MS
    this.random = options.random ?? Math.random
    this.now = options.now ?? (() => Date.now())
    this.createSubscriptionFn =
      options.createSubscription ?? createTwitchEventSubSubscription
    this.deleteSubscriptionFn =
      options.deleteSubscription ?? deleteTwitchEventSubSubscription
  }

  retain() {
    this.ownerCount += 1
    if (this.ownerTeardownTimer) {
      clearTimeout(this.ownerTeardownTimer)
      this.ownerTeardownTimer = null
    }
  }

  release() {
    this.ownerCount = Math.max(0, this.ownerCount - 1)
    if (this.ownerCount > 0 || this.ownerTeardownTimer) {
      return
    }

    this.ownerTeardownTimer = setTimeout(() => {
      this.ownerTeardownTimer = null
      if (this.ownerCount > 0) {
        return
      }
      this.setDesiredSubscriptions([])
      this.setAuth(null)
    }, OWNER_TEARDOWN_MS)
  }

  setHandlers(handlers: TwitchEventSubHandlers) {
    this.handlers = handlers
  }

  setAuth(auth: TwitchEventSubAuth | null) {
    const previousUserId = this.auth?.userId ?? null
    const previousToken = this.auth?.accessToken ?? null
    this.auth = auth

    if (!auth) {
      this.disconnect()
      return
    }

    if (previousUserId && previousUserId !== auth.userId) {
      this.disconnect()
      if (this.desired.size > 0) {
        this.ensureConnected()
      }
      return
    }

    if (previousToken && previousToken !== auth.accessToken) {
      this.disconnect()
      if (this.desired.size > 0) {
        this.ensureConnected()
      }
      return
    }

    if (this.desired.size > 0) {
      this.ensureConnected()
    }
  }

  setDesiredSubscriptions(subscriptions: TwitchEventSubDesiredSubscription[]) {
    const next = new Map<string, TwitchEventSubDesiredSubscription>()
    for (const subscription of subscriptions) {
      const key = eventSubSubscriptionKey(
        subscription.type,
        subscription.version,
        subscription.condition
      )
      if (next.has(key)) {
        next.set(key, subscription)
        continue
      }
      if (next.size >= this.maxSubscriptions) {
        continue
      }
      next.set(key, subscription)
    }

    const nextSignature = desiredSignature(next.values())
    const signatureChanged = nextSignature !== this.desiredSignature
    for (const key of this.permissionDeniedKeys) {
      if (!next.has(key)) {
        this.permissionDeniedKeys.delete(key)
      }
    }

    for (const [key, desired] of next) {
      const existing = this.active.get(key)
      if (existing) {
        existing.channelLogin = desired.channelLogin ?? null
      }
    }

    this.desired = next
    this.desiredSignature = nextSignature

    if (this.desired.size === 0) {
      this.disconnect()
      return
    }

    this.ensureConnected()
    if (signatureChanged || this.needsSubscriptionSync()) {
      this.queueSyncSubscriptions()
    }
  }

  disconnect() {
    this.shouldReconnect = false
    this.connectGeneration += 1
    this.syncGeneration += 1
    this.syncQueued = false
    this.reconnectAttempt = 0
    this.lastImmediateReconnectAt = 0
    this.transientRetryAttempt = 0
    this.clearReconnectTimer()
    this.clearRetryTimer()
    this.clearWelcomeTimer()
    this.clearStableConnectionTimer()
    this.clearKeepaliveTimer()
    this.sessionId = null
    this.closeSocket(this.migratingFromSocket)
    this.migratingFromSocket = null
    this.closeSocket(this.socket)
    this.socket = null
    this.active.clear()
    this.permissionDeniedKeys.clear()
  }

  reconnectIfNeeded() {
    if (!this.shouldReconnect || !this.auth || this.desired.size === 0) {
      return
    }
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN ||
        this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return
    }
    const now = this.now()
    if (
      this.lastImmediateReconnectAt > 0 &&
      now - this.lastImmediateReconnectAt < MIN_IMMEDIATE_RECONNECT_GAP_MS
    ) {
      return
    }
    this.lastImmediateReconnectAt = now
    this.clearReconnectTimer()
    this.openSocket(EVENTSUB_WS_URL)
  }

  private needsSubscriptionSync(): boolean {
    if (!this.sessionId) return false
    for (const key of this.desired.keys()) {
      if (this.permissionDeniedKeys.has(key)) continue
      const active = this.active.get(key)
      if (!active) return true
      if (active.status === "failed") return true
      if (active.status === "rejected") continue
      if (active.status === "pending" && !active.helixId) {
        continue
      }
      if (active.status !== "enabled") return true
    }
    for (const key of this.active.keys()) {
      if (!this.desired.has(key)) return true
    }
    return false
  }

  private hasRetryableFailedSubscriptions(): boolean {
    for (const key of this.desired.keys()) {
      if (this.permissionDeniedKeys.has(key)) continue
      if (this.active.get(key)?.status === "failed") {
        return true
      }
    }
    return false
  }

  private ensureConnected() {
    if (!this.auth) return
    this.shouldReconnect = true
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN ||
        this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return
    }
    this.openSocket(EVENTSUB_WS_URL)
  }

  private isLiveSocket(socket: WebSocket, generation: number) {
    if (this.migratingFromSocket === socket) {
      return true
    }
    return generation === this.connectGeneration && this.socket === socket
  }

  private openSocket(
    url: string,
    options?: { isReconnectMigration?: boolean }
  ) {
    this.clearReconnectTimer()
    this.clearWelcomeTimer()
    this.clearKeepaliveTimer()

    if (!options?.isReconnectMigration) {
      this.clearRetryTimer()
      this.clearStableConnectionTimer()
      this.transientRetryAttempt = 0
      this.closeSocket(this.migratingFromSocket)
      this.migratingFromSocket = null
      this.closeSocket(this.socket)
      this.socket = null
      this.sessionId = null
      this.active.clear()
    }

    const generation = ++this.connectGeneration
    const socket = new WebSocket(url)
    this.socket = socket
    this.lastMessageAt = this.now()
    this.armWelcomeTimeout(socket, generation)

    socket.onopen = () => {
      if (!this.isLiveSocket(socket, generation)) {
        return
      }
      this.lastMessageAt = this.now()
      if (generation === this.connectGeneration && this.socket === socket) {
        this.armWelcomeTimeout(socket, generation)
      }
    }

    socket.onmessage = (event) => {
      if (!this.isLiveSocket(socket, generation)) {
        return
      }
      this.handleMessage(event.data, socket, generation)
    }

    socket.onclose = () => {
      if (this.migratingFromSocket === socket) {
        this.migratingFromSocket = null
      }

      if (generation !== this.connectGeneration) {
        return
      }

      if (this.socket === socket) {
        this.socket = null
      }
      this.clearWelcomeTimer()
      this.clearStableConnectionTimer()
      this.clearKeepaliveTimer()
      this.clearRetryTimer()
      this.transientRetryAttempt = 0

      if (this.migratingFromSocket) {
        this.closeSocket(this.migratingFromSocket)
        this.migratingFromSocket = null
      }

      if (this.shouldReconnect && this.desired.size > 0 && this.auth) {
        this.sessionId = null
        this.active.clear()
        this.scheduleReconnect()
      }
    }

    socket.onerror = () => {
      if (!this.isLiveSocket(socket, generation)) {
        return
      }
      socket.close()
    }
  }

  private handleMessage(raw: unknown, socket: WebSocket, generation: number) {
    if (typeof raw !== "string") return

    let frame: EventSubFrame
    try {
      frame = JSON.parse(raw) as EventSubFrame
    } catch {
      return
    }

    const messageId = asString(frame.metadata?.message_id)
    const messageType = asString(frame.metadata?.message_type)
    if (!messageType) return

    if (messageId) {
      if (this.seenMessageIds.has(messageId)) {
        return
      }
      this.rememberMessageId(messageId)
    }

    this.lastMessageAt = Date.now()
    const isCurrentSocket =
      generation === this.connectGeneration && this.socket === socket

    switch (messageType) {
      case "session_welcome":
        if (isCurrentSocket) {
          this.handleWelcome(frame.payload)
        }
        break
      case "session_keepalive":
        break
      case "session_reconnect":
        if (isCurrentSocket) {
          this.handleReconnect(frame.payload)
        }
        break
      case "notification":
        this.handleNotification(frame)
        break
      case "revocation":
        this.handleRevocation(frame.payload)
        break
      default:
        break
    }
  }

  private handleWelcome(payload: unknown) {
    if (!isRecord(payload)) return
    const session = (payload as SessionWelcomePayload).session
    const sessionId = asString(session?.id)
    if (!sessionId) return

    this.clearWelcomeTimer()

    const keepalive = session?.keepalive_timeout_seconds
    if (
      typeof keepalive === "number" &&
      Number.isFinite(keepalive) &&
      keepalive > 0
    ) {
      this.keepaliveTimeoutSeconds = keepalive
    }

    this.sessionId = sessionId
    this.armKeepaliveWatch()
    this.armStableConnectionReset()

    if (this.migratingFromSocket) {
      this.closeSocket(this.migratingFromSocket)
      this.migratingFromSocket = null
    } else {
      this.active.clear()
      this.transientRetryAttempt = 0
      this.clearRetryTimer()
    }

    this.queueSyncSubscriptions()
  }

  private handleReconnect(payload: unknown) {
    if (!isRecord(payload)) return
    const reconnectUrl = asString(
      (payload as SessionReconnectPayload).session?.reconnect_url
    )
    if (!reconnectUrl) {
      this.connectGeneration += 1
      this.syncGeneration += 1
      this.clearWelcomeTimer()
      this.clearStableConnectionTimer()
      this.clearKeepaliveTimer()
      this.clearRetryTimer()
      this.transientRetryAttempt = 0
      const currentSocket = this.socket
      const migratingSocket = this.migratingFromSocket
      this.socket = null
      this.migratingFromSocket = null
      this.sessionId = null
      this.active.clear()
      this.closeSocket(migratingSocket)
      this.closeSocket(currentSocket)
      this.scheduleReconnect()
      return
    }

    const oldSocket = this.socket
    this.migratingFromSocket = oldSocket
    this.openSocket(reconnectUrl, { isReconnectMigration: true })
  }

  private handleNotification(frame: EventSubFrame) {
    if (!isRecord(frame.payload)) return
    const payload = frame.payload as NotificationPayload
    const subscription = payload.subscription
    const event = payload.event
    if (!subscription || !isRecord(event)) return

    const type = asString(subscription.type)
    const version = asString(subscription.version)
    const condition = isRecord(subscription.condition)
      ? Object.fromEntries(
          Object.entries(subscription.condition).map(([key, value]) => [
            key,
            asString(value),
          ])
        )
      : {}
    const key = eventSubSubscriptionKey(type, version, condition)
    const active = this.active.get(key)
    const subscriptionId = asString(subscription.id)
    if (active && !active.helixId && subscriptionId) {
      active.helixId = subscriptionId
      active.status = "enabled"
    }

    this.handlers.onNotification?.({
      messageId: asString(frame.metadata?.message_id),
      messageTimestamp: asString(frame.metadata?.message_timestamp),
      subscriptionType: type,
      subscriptionVersion: version,
      subscriptionId,
      condition,
      event,
      channelLogin: active?.channelLogin ?? null,
    })
  }

  private handleRevocation(payload: unknown) {
    if (!isRecord(payload)) return
    const subscription = (payload as RevocationPayload).subscription
    if (!subscription) return

    const type = asString(subscription.type)
    const condition = isRecord(subscription.condition)
      ? Object.fromEntries(
          Object.entries(subscription.condition).map(([key, value]) => [
            key,
            asString(value),
          ])
        )
      : {}

    let removed = false
    for (const [key, active] of this.active) {
      if (
        active.type === type &&
        conditionKey(active.condition) === conditionKey(condition)
      ) {
        this.active.delete(key)
        removed = true
      }
    }

    if (removed && this.desired.size > 0) {
      this.queueSyncSubscriptions()
    }
  }

  private queueSyncSubscriptions() {
    if (this.syncInFlight) {
      this.syncQueued = true
      return
    }
    this.syncInFlight = this.syncSubscriptions().finally(() => {
      this.syncInFlight = null
      if (this.syncQueued) {
        this.syncQueued = false
        this.queueSyncSubscriptions()
      }
    })
  }

  private async syncSubscriptions() {
    const auth = this.auth
    const sessionId = this.sessionId
    if (!auth || !sessionId) return

    const generation = ++this.syncGeneration
    this.clearRetryTimer()

    const staleHelixIds: string[] = []
    for (const [key, active] of [...this.active]) {
      if (this.desired.has(key)) continue
      this.active.delete(key)
      if (active.helixId) {
        staleHelixIds.push(active.helixId)
      }
    }

    if (staleHelixIds.length > 0) {
      let deleteCursor = 0
      const deleteWorkers = Array.from(
        { length: Math.min(DELETE_CONCURRENCY, staleHelixIds.length) },
        async () => {
          while (
            deleteCursor < staleHelixIds.length &&
            generation === this.syncGeneration
          ) {
            const subscriptionId = staleHelixIds[deleteCursor]
            deleteCursor += 1
            if (!subscriptionId) continue
            try {
              await this.deleteSubscriptionFn({
                accessToken: auth.accessToken,
                clientId: auth.clientId,
                subscriptionId,
              })
            } catch {
              // Best-effort cleanup; session drop also disables subs.
            }
          }
        }
      )
      await Promise.all(deleteWorkers)
      if (generation !== this.syncGeneration || this.sessionId !== sessionId) {
        return
      }
    }

    const toCreate: TwitchEventSubDesiredSubscription[] = []
    for (const [key, desired] of this.desired) {
      if (this.permissionDeniedKeys.has(key)) {
        continue
      }
      const existing = this.active.get(key)
      if (
        existing?.status === "enabled" ||
        existing?.status === "pending" ||
        existing?.status === "rejected"
      ) {
        existing.channelLogin = desired.channelLogin ?? null
        continue
      }

      this.active.set(key, {
        key,
        type: desired.type,
        version: desired.version,
        condition: desired.condition,
        channelLogin: desired.channelLogin ?? null,
        helixId: existing?.helixId ?? null,
        status: "pending",
      })
      toCreate.push(desired)
    }

    if (toCreate.length === 0) {
      if (!this.hasRetryableFailedSubscriptions()) {
        this.transientRetryAttempt = 0
      }
      return
    }

    let expiredReported = false
    let hadTransientFailure = false
    let cursor = 0
    const workerCount = Math.min(CREATE_CONCURRENCY, toCreate.length)
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < toCreate.length && !expiredReported) {
        const desired = toCreate[cursor]
        cursor += 1
        if (!desired) {
          continue
        }

        const key = eventSubSubscriptionKey(
          desired.type,
          desired.version,
          desired.condition
        )
        const pending = this.active.get(key)
        if (!pending || pending.status !== "pending") {
          continue
        }

        try {
          const created = await this.createSubscriptionWithRetry({
            auth,
            desired,
            sessionId,
            generation,
          })
          if (
            generation !== this.syncGeneration ||
            this.sessionId !== sessionId
          ) {
            return
          }
          pending.helixId = created.id
          pending.status = "enabled"
        } catch (error) {
          if (
            generation !== this.syncGeneration ||
            this.sessionId !== sessionId
          ) {
            return
          }
          if (error instanceof TwitchApiError && error.status === 409) {
            pending.status = "enabled"
            continue
          }
          if (error instanceof TwitchApiError && error.status === 401) {
            pending.status = "failed"
            if (!expiredReported) {
              expiredReported = true
              auth.onAuthFailure?.("expired")
            }
            continue
          }
          if (error instanceof TwitchApiError && error.status === 403) {
            pending.status = "failed"
            this.permissionDeniedKeys.add(key)
            continue
          }
          if (isTransientSubscriptionError(error)) {
            pending.status = "failed"
            hadTransientFailure = true
            continue
          }
          pending.status = "rejected"
        }
      }
    })
    await Promise.all(workers)

    if (generation !== this.syncGeneration || this.sessionId !== sessionId) {
      return
    }

    if (expiredReported) {
      for (const active of this.active.values()) {
        if (active.status === "pending" && !active.helixId) {
          active.status = "failed"
        }
      }
      this.clearRetryTimer()
      return
    }

    if (hadTransientFailure || this.hasRetryableFailedSubscriptions()) {
      this.scheduleTransientRetry()
    } else {
      this.transientRetryAttempt = 0
      this.clearRetryTimer()
    }
  }

  private async createSubscriptionWithRetry({
    auth,
    desired,
    sessionId,
    generation,
  }: {
    auth: TwitchEventSubAuth
    desired: TwitchEventSubDesiredSubscription
    sessionId: string
    generation: number
  }) {
    let attempt = 0
    while (true) {
      try {
        return await this.createSubscriptionFn({
          accessToken: auth.accessToken,
          clientId: auth.clientId,
          subscription: {
            type: desired.type,
            version: desired.version,
            condition: desired.condition,
            transport: {
              method: "websocket",
              session_id: sessionId,
            },
          },
        })
      } catch (error) {
        if (
          generation !== this.syncGeneration ||
          this.sessionId !== sessionId
        ) {
          throw error
        }
        if (
          !(error instanceof TwitchApiError) ||
          error.status !== 429 ||
          attempt >= CREATE_RETRY_MAX
        ) {
          throw error
        }
        attempt += 1
        const delay =
          error.retryAfterMs && error.retryAfterMs > 0
            ? error.retryAfterMs
            : CREATE_RETRY_FALLBACK_MS * 2 ** (attempt - 1)
        await sleep(delay)
      }
    }
  }

  private armWelcomeTimeout(socket: WebSocket, generation: number) {
    this.clearWelcomeTimer()
    this.welcomeTimer = setTimeout(() => {
      this.welcomeTimer = null
      if (generation !== this.connectGeneration || this.socket !== socket) {
        return
      }
      this.connectGeneration += 1
      this.syncGeneration += 1
      this.clearKeepaliveTimer()
      this.clearRetryTimer()
      this.transientRetryAttempt = 0
      this.sessionId = null
      this.active.clear()
      const oldMigrating = this.migratingFromSocket
      this.migratingFromSocket = null
      this.socket = null
      this.closeSocket(oldMigrating)
      this.closeSocket(socket)
      if (this.shouldReconnect && this.desired.size > 0 && this.auth) {
        this.scheduleReconnect()
      }
    }, this.welcomeTimeoutMs)
  }

  private armKeepaliveWatch() {
    this.clearKeepaliveTimer()
    const timeoutMs = Math.max(
      this.keepaliveTimeoutSeconds * 1000 + 2_000,
      this.welcomeTimeoutMs
    )
    this.keepaliveTimer = setInterval(() => {
      if (!this.shouldReconnect) return
      if (Date.now() - this.lastMessageAt > timeoutMs) {
        this.connectGeneration += 1
        this.syncGeneration += 1
        this.clearKeepaliveTimer()
        this.clearWelcomeTimer()
        this.clearRetryTimer()
        this.transientRetryAttempt = 0
        const currentSocket = this.socket
        const migratingSocket = this.migratingFromSocket
        this.socket = null
        this.migratingFromSocket = null
        this.sessionId = null
        this.active.clear()
        this.closeSocket(migratingSocket)
        this.closeSocket(currentSocket)
        this.scheduleReconnect()
      }
    }, 1_000)
  }

  private scheduleTransientRetry() {
    if (!this.sessionId || !this.auth || this.desired.size === 0) {
      return
    }
    if (this.retryTimer) return

    const delay = Math.min(
      this.retryMaxMs,
      this.retryMinMs * 2 ** this.transientRetryAttempt
    )
    this.transientRetryAttempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (!this.sessionId || !this.auth || this.desired.size === 0) {
        return
      }
      if (this.needsSubscriptionSync()) {
        this.queueSyncSubscriptions()
      }
    }, delay)
  }

  private scheduleReconnect() {
    if (!this.shouldReconnect || this.desired.size === 0 || !this.auth) {
      return
    }
    if (this.reconnectTimer) return

    const delay = computeReconnectDelayMs({
      attempt: this.reconnectAttempt,
      minMs: this.reconnectMinMs,
      maxMs: this.reconnectMaxMs,
      random: this.random,
    })
    this.reconnectAttempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.openSocket(EVENTSUB_WS_URL)
    }, delay)
  }

  private armStableConnectionReset() {
    this.clearStableConnectionTimer()
    if (this.stableConnectionMs <= 0) {
      this.reconnectAttempt = 0
      return
    }
    const generation = this.connectGeneration
    this.stableConnectionTimer = setTimeout(() => {
      this.stableConnectionTimer = null
      if (generation === this.connectGeneration && this.sessionId !== null) {
        this.reconnectAttempt = 0
      }
    }, this.stableConnectionMs)
  }

  private clearStableConnectionTimer() {
    if (this.stableConnectionTimer) {
      clearTimeout(this.stableConnectionTimer)
      this.stableConnectionTimer = null
    }
  }

  private rememberMessageId(messageId: string) {
    this.seenMessageIds.add(messageId)
    this.seenMessageIdOrder.push(messageId)
    while (this.seenMessageIdOrder.length > SEEN_MESSAGE_IDS_LIMIT) {
      const oldest = this.seenMessageIdOrder.shift()
      if (oldest) {
        this.seenMessageIds.delete(oldest)
      }
    }
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private clearRetryTimer() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  private clearWelcomeTimer() {
    if (this.welcomeTimer) {
      clearTimeout(this.welcomeTimer)
      this.welcomeTimer = null
    }
  }

  private clearKeepaliveTimer() {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer)
      this.keepaliveTimer = null
    }
  }

  private closeSocket(socket: WebSocket | null) {
    if (!socket) return
    if (socket.readyState < WebSocket.CLOSING) {
      socket.close(1000)
    }
  }
}

let sharedClient: TwitchEventSubClient | null = null

export function getTwitchEventSubClient(): TwitchEventSubClient {
  if (!sharedClient) {
    sharedClient = new TwitchEventSubClient()
  }
  return sharedClient
}
