import * as React from "react"

import { ChatOverlay } from "@/components/overlay/chat-overlay"
import { useChatOverlay } from "@/hooks/streaming/use-chat-overlay"
import type { ObsClientStatus } from "@/lib/obs/obs-client"
import type { ObsEndpoint } from "@/lib/obs/obs-endpoint"
import { parseChatOverlayHash } from "@/lib/streaming/overlay-link"

function subscribeToHash(listener: () => void) {
  window.addEventListener("hashchange", listener)
  return () => window.removeEventListener("hashchange", listener)
}

function getHash() {
  return window.location.hash
}

function getSetupProblem(
  endpoint: ObsEndpoint | null,
  status: ObsClientStatus
): string | null {
  if (!endpoint) {
    return "This overlay link is incomplete. Copy it again from Settings > Chat Overlay in Peepochat."
  }
  if (status.state !== "failed") {
    return null
  }

  switch (status.reason) {
    case "authentication":
      return "OBS didn't accept the password in this overlay link. Copy it again from Settings > Chat Overlay in Peepochat."
    case "unsupported-version":
      return "This version of OBS isn't supported. Update OBS, then refresh this source."
    case "insecure-context":
    case "invalid-endpoint":
      return "This overlay can't connect to the OBS address in its link. Check the connection settings in Peepochat."
    case "kicked":
      return null
  }
}

export function ChatOverlayPage() {
  const hash = React.useSyncExternalStore(subscribeToHash, getHash)
  const endpoint = React.useMemo(() => parseChatOverlayHash(hash), [hash])
  const { status, state } = useChatOverlay(endpoint)
  const problem = getSetupProblem(endpoint, status)

  return (
    <div className="h-svh w-full">
      {problem ? (
        <p className="m-4 max-w-md rounded-lg bg-black px-4 py-3 text-base text-white">
          {problem}
        </p>
      ) : state.appearance ? (
        <ChatOverlay appearance={state.appearance} messages={state.messages} />
      ) : null}
    </div>
  )
}
