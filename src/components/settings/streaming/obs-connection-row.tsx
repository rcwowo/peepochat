import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import type { ObsFailureReason } from "@/lib/obs/obs-client"
import { useStreaming } from "@/lib/streaming/streaming-context"
import type { StreamingHostStatus } from "@/lib/streaming/streaming-host"
import { cn } from "@/lib/utils"

const FAILURE_DETAILS: Record<ObsFailureReason, string> = {
  authentication:
    "OBS didn't accept the password. Check it against the one in OBS.",
  "unsupported-version":
    "This version of OBS isn't supported. Update to OBS 28 or newer.",
  kicked: "OBS disconnected Peepochat.",
  "invalid-endpoint": "The address or port isn't valid.",
  "insecure-context":
    "Your browser blocked the connection. Peepochat can only reach OBS on this computer unless it's also being served locally.",
}

function describeConnected(overlayCount: number): string {
  if (overlayCount === 0) {
    return "Connected."
  }
  return overlayCount === 1
    ? "Connected with 1 overlay open."
    : `Connected with ${overlayCount} overlays open.`
}

function describeStatus(status: StreamingHostStatus): {
  detail: string
  tone: "idle" | "pending" | "success" | "error"
} {
  switch (status.state) {
    case "disabled":
      return {
        detail: "Connects whenever Peepochat and OBS are open.",
        tone: "idle",
      }
    case "standby":
      return {
        detail:
          "Another tab is using the connection. This one takes over when it closes.",
        tone: "idle",
      }
    case "connecting":
      return { detail: "Connecting…", tone: "pending" }
    case "reconnecting":
      return {
        detail:
          "Can't reach OBS, trying again. Make sure it's open and its WebSocket server is enabled.",
        tone: "pending",
      }
    case "connected":
      return {
        detail: describeConnected(status.overlayCount),
        tone: "success",
      }
    case "failed":
      return {
        detail: status.failure
          ? FAILURE_DETAILS[status.failure]
          : "OBS closed the connection.",
        tone: "error",
      }
  }
}

export function ObsConnectionRow({
  enabled,
  onEnabledChange,
}: {
  enabled: boolean
  onEnabledChange: (enabled: boolean) => void
}) {
  const { host, status } = useStreaming()
  const { detail, tone } = describeStatus(status)

  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          aria-hidden
          className="flex size-4 shrink-0 items-center justify-center"
        >
          <span
            className={cn(
              "size-2 rounded-full",
              tone === "idle" && "bg-muted-foreground/50",
              tone === "pending" &&
                "animate-pulse bg-amber-500 motion-reduce:animate-none",
              tone === "success" && "bg-emerald-500",
              tone === "error" && "bg-destructive"
            )}
          />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm leading-tight font-medium">
            Connect to OBS
          </div>
          <p
            role="status"
            className="mt-0.5 text-xs leading-snug text-muted-foreground"
          >
            {detail}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {status.state === "failed" || status.state === "reconnecting" ? (
          <Button variant="outline" size="xs" onClick={() => host.retry()}>
            Retry
          </Button>
        ) : null}
        <Switch
          aria-label="Connect to OBS"
          checked={enabled}
          onCheckedChange={onEnabledChange}
        />
      </div>
    </div>
  )
}
