import * as React from "react"

import type {
  StreamingHost,
  StreamingHostStatus,
} from "@/lib/streaming/streaming-host"

export type StreamingContextValue = {
  host: StreamingHost
  status: StreamingHostStatus
}

export const StreamingContext =
  React.createContext<StreamingContextValue | null>(null)

export function useStreaming() {
  const context = React.useContext(StreamingContext)
  if (!context) {
    throw new Error("useStreaming must be used within a StreamingHostProvider")
  }
  return context
}
