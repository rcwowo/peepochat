import * as React from "react"

import type { usePeepochatConfig } from "@/hooks/peepochat/use-peepochat-config"
import type { AppConfig } from "@/lib/peepochat/peepochat-config"
import { useStreaming } from "@/lib/streaming/streaming-context"

export function useDoNotDisturb({
  config,
  updateConfig,
}: {
  config: AppConfig
  updateConfig: ReturnType<typeof usePeepochatConfig>["updateConfig"]
}) {
  const { status } = useStreaming()
  const manual = config.highlights.doNotDisturbEnabled
  const automatic =
    config.streaming.obs.doNotDisturbWhileConnected &&
    status.state === "connected"
  const [dismissed, setDismissed] = React.useState(false)

  if (dismissed && !automatic) {
    setDismissed(false)
  }

  const setDoNotDisturb = React.useCallback(
    (enabled: boolean) => {
      if (automatic) {
        setDismissed(!enabled)
        if (enabled) {
          return
        }
      }
      updateConfig((current) =>
        current.highlights.doNotDisturbEnabled === enabled
          ? current
          : {
              ...current,
              highlights: {
                ...current.highlights,
                doNotDisturbEnabled: enabled,
              },
            }
      )
    },
    [automatic, updateConfig]
  )

  return {
    doNotDisturbEnabled: manual || (automatic && !dismissed),
    setDoNotDisturb,
  }
}
