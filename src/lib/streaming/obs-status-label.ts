import type { ObsOutputs } from "@/lib/obs/obs-outputs"
import type { StreamingHostStatus } from "@/lib/streaming/streaming-host"

function describeOutputs({ stream, record }: ObsOutputs): string {
  if (stream === "reconnecting") {
    return "Stream reconnecting"
  }
  if (stream === "active") {
    return record === "active" ? "Streaming and recording" : "Streaming"
  }
  if (record === "active") {
    return "Recording"
  }
  return record === "paused" ? "Recording paused" : "Connected"
}

export function getObsStatusLabel(status: StreamingHostStatus): string {
  switch (status.state) {
    case "disabled":
      return "Off"
    case "standby":
      return "Active in another tab"
    case "connecting":
      return "Connecting…"
    case "reconnecting":
      return "Can't reach OBS"
    case "failed":
      return "Couldn't connect"
    case "connected":
      return describeOutputs(status.outputs)
  }
}
