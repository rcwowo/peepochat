import * as React from "react"

import { ObsClient, type ObsClientStatus } from "@/lib/obs/obs-client"
import type { ObsEndpoint } from "@/lib/obs/obs-endpoint"
import {
  chatOverlayReducer,
  getOverlayMessageExpiry,
  INITIAL_CHAT_OVERLAY_STATE,
  type ChatOverlayState,
} from "@/lib/streaming/chat-overlay-state"
import {
  createEnvelope,
  parseEnvelope,
  type ProtocolMessage,
} from "@/lib/streaming/protocol"

const HEARTBEAT_INTERVAL_MS = 10_000

export function useChatOverlay(endpoint: ObsEndpoint | null): {
  status: ObsClientStatus
  state: ChatOverlayState
} {
  const [client] = React.useState(() => new ObsClient())
  const [overlayId] = React.useState(() => crypto.randomUUID())
  const [state, dispatch] = React.useReducer(
    chatOverlayReducer,
    INITIAL_CHAT_OVERLAY_STATE
  )
  const status = React.useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot
  )
  const connected = status.state === "connected"
  const { hostId, appearance, messages } = state

  const send = React.useCallback(
    (message: ProtocolMessage) => {
      void client.broadcast(createEnvelope(overlayId, message))
    },
    [client, overlayId]
  )

  React.useEffect(
    () =>
      client.onCustomEvent((data) => {
        const envelope = parseEnvelope(data)
        if (envelope && envelope.sender !== overlayId) {
          dispatch({
            type: "envelope",
            envelope,
            overlayId,
            now: performance.now(),
          })
        }
      }),
    [client, overlayId]
  )

  React.useEffect(() => {
    if (!endpoint) {
      return
    }
    client.connect(endpoint)
    return () => client.disconnect()
  }, [client, endpoint])

  React.useEffect(() => {
    if (connected) {
      send({ type: "chat-overlay.hello", data: {} })
    }
  }, [connected, send])

  React.useEffect(() => {
    const timer = window.setInterval(() => {
      dispatch({ type: "tick", now: performance.now() })
      send(
        hostId === null
          ? { type: "chat-overlay.hello", data: {} }
          : { type: "chat-overlay.ping", data: { hostId } }
      )
    }, HEARTBEAT_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [hostId, send])

  React.useEffect(() => {
    if (!appearance) {
      return
    }
    const expiries = messages.flatMap((entry) => {
      const expiry = getOverlayMessageExpiry(entry, appearance)
      return expiry === null ? [] : [expiry]
    })
    if (expiries.length === 0) {
      return
    }
    const timer = window.setTimeout(
      () => dispatch({ type: "tick", now: performance.now() }),
      Math.max(0, Math.min(...expiries) - performance.now()) + 1
    )
    return () => window.clearTimeout(timer)
  }, [appearance, messages])

  return { status, state }
}
