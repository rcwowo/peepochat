import type {
  OverlayMessage,
  OverlayRemoval,
  ProtocolEnvelope,
} from "@/lib/streaming/protocol"
import type { ChatOverlayAppearance } from "@/lib/streaming/streaming-config"

export const OVERLAY_HOST_TIMEOUT_MS = 35_000
export const OVERLAY_FADE_OUT_MS = 600

export type DisplayedOverlayMessage = {
  message: OverlayMessage
  shownAt: number
  ageOnArrivalMs: number
}

export type ChatOverlayState = {
  hostId: string | null
  hostSeenAt: number
  appearance: ChatOverlayAppearance | null
  messages: DisplayedOverlayMessage[]
}

export type ChatOverlayAction =
  | {
      type: "envelope"
      envelope: ProtocolEnvelope
      overlayId: string
      now: number
    }
  | { type: "tick"; now: number }

export const INITIAL_CHAT_OVERLAY_STATE: ChatOverlayState = {
  hostId: null,
  hostSeenAt: 0,
  appearance: null,
  messages: [],
}

export function matchesOverlayRemoval(
  message: OverlayMessage,
  removal: OverlayRemoval
): boolean {
  switch (removal.kind) {
    case "messages":
      return removal.messageIds.includes(message.id)
    case "user":
      return (
        (removal.userId !== null && message.userId === removal.userId) ||
        (removal.userName !== null &&
          message.userName.toLowerCase() === removal.userName.toLowerCase())
      )
    case "all":
      return true
  }
}

export function getOverlayMessageExpiry(
  entry: DisplayedOverlayMessage,
  appearance: ChatOverlayAppearance
): number | null {
  if (appearance.messageDurationSeconds === 0) {
    return null
  }
  const fadeMs = appearance.animationsEnabled ? OVERLAY_FADE_OUT_MS : 0
  return entry.shownAt + appearance.messageDurationSeconds * 1000 + fadeMs
}

function trimMessages(
  messages: DisplayedOverlayMessage[],
  appearance: ChatOverlayAppearance,
  now: number
): DisplayedOverlayMessage[] {
  const visible = messages.filter((entry) => {
    const expiry = getOverlayMessageExpiry(entry, appearance)
    return expiry === null || expiry > now
  })
  const trimmed = visible.slice(-appearance.maxMessages)
  return trimmed.length === messages.length ? messages : trimmed
}

function applyEnvelope(
  state: ChatOverlayState,
  envelope: ProtocolEnvelope,
  overlayId: string,
  now: number
): ChatOverlayState {
  if (envelope.type === "chat-overlay.snapshot") {
    const { appearance, messages, overlayId: target } = envelope.data
    if (target !== null && target !== overlayId) {
      return state
    }

    const displayed = new Map(
      state.messages.map((entry) => [entry.message.id, entry])
    )
    return {
      hostId: envelope.sender,
      hostSeenAt: now,
      appearance,
      messages: trimMessages(
        messages.map(
          ({ message, ageMs }) =>
            displayed.get(message.id) ?? {
              message,
              shownAt: now - ageMs,
              ageOnArrivalMs: ageMs,
            }
        ),
        appearance,
        now
      ),
    }
  }

  if (
    state.hostId === null ||
    state.appearance === null ||
    envelope.sender !== state.hostId
  ) {
    return state
  }

  switch (envelope.type) {
    case "chat-overlay.appearance":
      return {
        ...state,
        hostSeenAt: now,
        appearance: envelope.data.appearance,
        messages: trimMessages(state.messages, envelope.data.appearance, now),
      }
    case "chat-overlay.message": {
      const { message } = envelope.data
      if (state.messages.some((entry) => entry.message.id === message.id)) {
        return { ...state, hostSeenAt: now }
      }
      return {
        ...state,
        hostSeenAt: now,
        messages: trimMessages(
          [...state.messages, { message, shownAt: now, ageOnArrivalMs: 0 }],
          state.appearance,
          now
        ),
      }
    }
    case "chat-overlay.remove":
      return {
        ...state,
        hostSeenAt: now,
        messages: state.messages.filter(
          ({ message }) => !matchesOverlayRemoval(message, envelope.data)
        ),
      }
    case "chat-overlay.pong":
      return { ...state, hostSeenAt: now }
    default:
      return state
  }
}

export function chatOverlayReducer(
  state: ChatOverlayState,
  action: ChatOverlayAction
): ChatOverlayState {
  switch (action.type) {
    case "envelope":
      return applyEnvelope(state, action.envelope, action.overlayId, action.now)
    case "tick": {
      if (
        state.hostSeenAt + OVERLAY_HOST_TIMEOUT_MS <= action.now &&
        (state.hostId !== null || state.messages.length > 0)
      ) {
        return { ...state, hostId: null, messages: [] }
      }
      if (!state.appearance) {
        return state
      }
      const messages = trimMessages(
        state.messages,
        state.appearance,
        action.now
      )
      return messages === state.messages ? state : { ...state, messages }
    }
  }
}
