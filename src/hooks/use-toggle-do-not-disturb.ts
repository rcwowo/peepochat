import * as React from "react"
import { toast } from "sonner"

import { usePeepochatSettings } from "@/lib/peepochat/peepochat-context"

export function useToggleDoNotDisturb() {
  const { doNotDisturbEnabled, setDoNotDisturb } = usePeepochatSettings()

  return React.useCallback(() => {
    const nextEnabled = !doNotDisturbEnabled
    setDoNotDisturb(nextEnabled)
    toast(nextEnabled ? "Do not disturb is on" : "Do not disturb is off")
  }, [doNotDisturbEnabled, setDoNotDisturb])
}
