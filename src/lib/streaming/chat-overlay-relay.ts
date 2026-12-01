import {
  isOverlayMessageVisible,
  type OverlayMessageContext,
  createOverlayMessage,
} from "@/lib/streaming/overlay-message"
import type {
  OverlayMessage,
  OverlayRemoval,
  ProtocolEnvelope,
  ProtocolMessage,
} from "@/lib/streaming/protocol"
import {
  getChatOverlayAppearance,
  type ChatOverlayAppearance,
  type ChatOverlayConfig,
} from "@/lib/streaming/streaming-config"
import { matchesOverlayRemoval } from "@/lib/streaming/chat-overlay-state"
import { normalizeChannelLogin } from "@/lib/twitch/channel/channel"
import type { TwitchChatMessage } from "@/lib/twitch/chat/chat"
import type { TwitchChatModerationEvent } from "@/lib/twitch/chat/types"

export const OVERLAY_HISTORY_LIMIT = 100
export const OVERLAY_PRESENCE_TIMEOUT_MS = 35_000

type HistoryEntry = { message: OverlayMessage; receivedAt: number }

export type ChatOverlayRelayOptions = {
  hostId: string
  config: ChatOverlayConfig
  channelLogin: string
  send: (message: ProtocolMessage) => void
  onPresenceChange?: () => void
  now?: () => number
}

function shallowEqual<T extends object>(left: T, right: T) {
  return (Object.keys(left) as (keyof T)[]).every(
    (key) => left[key] === right[key]
  )
}

function keepsSameMessages(left: ChatOverlayConfig, right: ChatOverlayConfig) {
  return (
    left.maxMessages === right.maxMessages &&
    left.messageDurationSeconds === right.messageDurationSeconds &&
    left.hideCommands === right.hideCommands &&
    left.hiddenUsers.length === right.hiddenUsers.length &&
    left.hiddenUsers.every((user, index) => user === right.hiddenUsers[index])
  )
}

export class ChatOverlayRelay {
  private readonly hostId: string
  private readonly send: (message: ProtocolMessage) => void
  private readonly onPresenceChange: () => void
  private readonly now: () => number
  private readonly overlays = new Map<string, number>()
  private history: HistoryEntry[] = []
  private config: ChatOverlayConfig
  private appearance: ChatOverlayAppearance
  private channelLogin: string
  private connected = false

  constructor(options: ChatOverlayRelayOptions) {
    this.hostId = options.hostId
    this.config = options.config
    this.appearance = getChatOverlayAppearance(options.config)
    this.channelLogin = normalizeChannelLogin(options.channelLogin)
    this.send = options.send
    this.onPresenceChange = options.onPresenceChange ?? (() => undefined)
    this.now = options.now ?? (() => performance.now())
  }

  get overlayCount() {
    return this.overlays.size
  }

  setConnected(connected: boolean) {
    if (this.connected === connected) {
      return
    }
    this.connected = connected
    if (connected) {
      this.sendSnapshot(null)
    } else {
      this.clearPresence()
    }
  }

  setConfig(config: ChatOverlayConfig) {
    const previousConfig = this.config
    const previousAppearance = this.appearance
    this.config = config
    this.appearance = getChatOverlayAppearance(config)

    if (!keepsSameMessages(previousConfig, config)) {
      this.sendSnapshot(null)
      return
    }
    if (!shallowEqual(previousAppearance, this.appearance)) {
      this.emit({
        type: "chat-overlay.appearance",
        data: { appearance: this.appearance },
      })
    }
  }

  setChannel(channelLogin: string) {
    const normalized = normalizeChannelLogin(channelLogin)
    if (normalized === this.channelLogin) {
      return
    }
    this.channelLogin = normalized
    this.history = []
    this.sendSnapshot(null)
  }

  resync() {
    this.sendSnapshot(null)
  }

  reset() {
    this.history = []
  }

  acceptsChannel(channelLogin: string) {
    return (
      this.channelLogin !== "" &&
      normalizeChannelLogin(channelLogin) === this.channelLogin
    )
  }

  handleChatMessage(
    message: TwitchChatMessage,
    context: OverlayMessageContext
  ) {
    if (!this.acceptsChannel(message.channel) || message.deletedAt !== null) {
      return
    }
    if (this.history.some((entry) => entry.message.id === message.id)) {
      return
    }

    const overlayMessage = createOverlayMessage(message, context)
    this.history.push({ message: overlayMessage, receivedAt: this.now() })
    if (this.history.length > OVERLAY_HISTORY_LIMIT) {
      this.history.splice(0, this.history.length - OVERLAY_HISTORY_LIMIT)
    }

    if (isOverlayMessageVisible(overlayMessage, this.config)) {
      this.emit({
        type: "chat-overlay.message",
        data: { message: overlayMessage },
      })
    }
  }

  handleModeration(event: TwitchChatModerationEvent) {
    if (!this.acceptsChannel(event.channel)) {
      return
    }

    switch (event.kind) {
      case "message":
        this.remove({ kind: "messages", messageIds: [event.messageId] })
        return
      case "user":
        this.remove({
          kind: "user",
          userId: event.userId,
          userName: event.userName,
        })
        return
      case "clear":
        this.remove({ kind: "all" })
    }
  }

  removeUsers(
    matches: (userId: string | null, userName: string | null) => boolean
  ) {
    const messageIds = this.history
      .filter(({ message }) => matches(message.userId, message.userName))
      .map(({ message }) => message.id)
    if (messageIds.length > 0) {
      this.remove({ kind: "messages", messageIds })
    }
  }

  handleEnvelope(envelope: ProtocolEnvelope) {
    if (envelope.sender === this.hostId) {
      return
    }

    if (envelope.type === "chat-overlay.hello") {
      this.markPresent(envelope.sender)
      this.sendSnapshot(envelope.sender)
      return
    }

    if (
      envelope.type === "chat-overlay.ping" &&
      envelope.data.hostId === this.hostId
    ) {
      this.markPresent(envelope.sender)
      this.emit({
        type: "chat-overlay.pong",
        data: { overlayId: envelope.sender },
      })
    }
  }

  prunePresence() {
    const cutoff = this.now() - OVERLAY_PRESENCE_TIMEOUT_MS
    let changed = false
    for (const [overlayId, lastSeen] of this.overlays) {
      if (lastSeen < cutoff) {
        this.overlays.delete(overlayId)
        changed = true
      }
    }
    if (changed) {
      this.onPresenceChange()
    }
  }

  private remove(removal: OverlayRemoval) {
    this.history = this.history.filter(
      ({ message }) => !matchesOverlayRemoval(message, removal)
    )
    this.emit({ type: "chat-overlay.remove", data: removal })
  }

  private sendSnapshot(overlayId: string | null) {
    const now = this.now()
    const messages = this.history
      .filter(({ message }) => isOverlayMessageVisible(message, this.config))
      .slice(-this.config.maxMessages)
      .map(({ message, receivedAt }) => ({
        message,
        ageMs: Math.max(0, Math.round(now - receivedAt)),
      }))

    this.emit({
      type: "chat-overlay.snapshot",
      data: { overlayId, appearance: this.appearance, messages },
    })
  }

  private emit(message: ProtocolMessage) {
    if (this.connected) {
      this.send(message)
    }
  }

  private markPresent(overlayId: string) {
    const known = this.overlays.has(overlayId)
    this.overlays.set(overlayId, this.now())
    if (!known) {
      this.onPresenceChange()
    }
  }

  private clearPresence() {
    if (this.overlays.size === 0) {
      return
    }
    this.overlays.clear()
    this.onPresenceChange()
  }
}
