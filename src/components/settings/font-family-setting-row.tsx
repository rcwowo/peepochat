import * as React from "react"

import { SettingsInputRow } from "@/components/settings/settings-primitives"

export function FontFamilySettingRow({
  fontFamily,
  onCommit,
}: {
  fontFamily: string
  onCommit: (fontFamily: string) => void
}) {
  const [draft, setDraft] = React.useState(fontFamily)

  const commit = React.useCallback(() => {
    const next = draft.trim()
    if (next === fontFamily) return
    onCommit(next)
  }, [draft, fontFamily, onCommit])

  return (
    <SettingsInputRow
      label="Font family"
      description="Google or system font name. Leave empty for the app default."
      value={draft}
      placeholder="Inter, sans-serif, monospace, etc."
      onChange={setDraft}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur()
        }
      }}
    />
  )
}
