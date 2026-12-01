import { isObsLive } from "@/lib/obs/obs-outputs"
import { useStreaming } from "@/lib/streaming/streaming-context"
import { getObsStatusLabel } from "@/lib/streaming/obs-status-label"
import { cn } from "@/lib/utils"

export function ObsStatusDot({ labelled = false }: { labelled?: boolean }) {
  const { status } = useStreaming()
  if (status.state !== "connected") {
    return null
  }

  return (
    <span
      className={cn(
        "size-2 shrink-0 rounded-full",
        isObsLive(status.outputs) ? "bg-red-500" : "bg-emerald-500"
      )}
    >
      {labelled ? (
        <span className="sr-only">OBS: {getObsStatusLabel(status)}</span>
      ) : null}
    </span>
  )
}
