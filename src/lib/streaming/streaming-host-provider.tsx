import * as React from "react"

import {
  StreamingContext,
  type StreamingContextValue,
} from "@/lib/streaming/streaming-context"
import { StreamingHost } from "@/lib/streaming/streaming-host"

export function StreamingHostProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const [host] = React.useState(() => new StreamingHost())
  const status = React.useSyncExternalStore(
    host.subscribe,
    host.getSnapshot,
    host.getSnapshot
  )
  const value = React.useMemo<StreamingContextValue>(
    () => ({ host, status }),
    [host, status]
  )

  return (
    <StreamingContext.Provider value={value}>
      {children}
    </StreamingContext.Provider>
  )
}
