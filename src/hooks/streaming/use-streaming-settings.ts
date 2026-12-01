import * as React from "react"

import { usePeepochatSettings } from "@/lib/peepochat/peepochat-context"
import type {
  ChatOverlayConfig,
  ObsConfig,
} from "@/lib/streaming/streaming-config"

export function useStreamingSettings() {
  const { config, updateConfig } = usePeepochatSettings()

  const updateObs = React.useCallback(
    (patch: Partial<ObsConfig>) => {
      updateConfig((current) => ({
        ...current,
        streaming: {
          ...current.streaming,
          obs: { ...current.streaming.obs, ...patch },
        },
      }))
    },
    [updateConfig]
  )

  const updateChatOverlay = React.useCallback(
    (patch: Partial<ChatOverlayConfig>) => {
      updateConfig((current) => ({
        ...current,
        streaming: {
          ...current.streaming,
          chatOverlay: { ...current.streaming.chatOverlay, ...patch },
        },
      }))
    },
    [updateConfig]
  )

  return { streaming: config.streaming, updateObs, updateChatOverlay }
}
