import * as React from "react"
import { BellOffIcon, EyeIcon, EyeOffIcon } from "lucide-react"

import {
  SettingsCallout,
  SettingsGroup,
  SettingsSection,
  SettingsSwitchRow,
  SettingsTab,
} from "@/components/settings/settings-primitives"
import { ObsConnectionRow } from "@/components/settings/streaming/obs-connection-row"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"
import { useStreamingSettings } from "@/hooks/streaming/use-streaming-settings"
import {
  isValidObsHost,
  isValidObsPort,
  normalizeObsHost,
  OBS_DEFAULT_HOST,
  OBS_DEFAULT_PORT,
  OBS_PORT_MAX,
  OBS_PORT_MIN,
} from "@/lib/obs/obs-endpoint"

function ConnectionField({
  label,
  description,
  value,
  onCommit,
  validate,
  error,
  secret = false,
  ...inputProps
}: {
  label: string
  description?: string
  value: string
  onCommit: (value: string) => void
  validate?: (value: string) => boolean
  error?: string
  secret?: boolean
} & Pick<
  React.ComponentProps<"input">,
  "inputMode" | "placeholder" | "maxLength"
>) {
  const id = React.useId()
  const [draft, setDraft] = React.useState(value)
  const [syncedValue, setSyncedValue] = React.useState(value)
  const [revealed, setRevealed] = React.useState(false)

  if (value !== syncedValue) {
    setSyncedValue(value)
    setDraft(value)
  }

  const invalid = validate ? !validate(draft) : false

  const commit = () => {
    if (!invalid && draft !== value) {
      onCommit(draft)
    }
  }

  return (
    <div className="space-y-1.5 px-3 py-2.5">
      <div>
        <Label htmlFor={id} className="text-sm">
          {label}
        </Label>
        {description ? (
          <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <InputGroup>
        <InputGroupInput
          {...inputProps}
          id={id}
          type={secret && !revealed ? "password" : "text"}
          autoComplete={secret ? "new-password" : "off"}
          spellCheck={false}
          value={draft}
          aria-invalid={invalid}
          aria-describedby={invalid && error ? `${id}-error` : undefined}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              commit()
            }
          }}
        />
        {secret ? (
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              aria-label={revealed ? "Hide password" : "Show password"}
              aria-pressed={revealed}
              onClick={() => setRevealed((current) => !current)}
            >
              {revealed ? <EyeOffIcon /> : <EyeIcon />}
            </InputGroupButton>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
      {invalid && error ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function ObsConnectionTab() {
  const { streaming, updateObs } = useStreamingSettings()
  const { obs } = streaming

  return (
    <SettingsTab>
      <SettingsSection title="Connection">
        <SettingsGroup>
          <ObsConnectionRow
            enabled={obs.enabled}
            onEnabledChange={(enabled) => updateObs({ enabled })}
          />
          <SettingsSwitchRow
            icon={BellOffIcon}
            title="Do not disturb while connected"
            description="Silence notification sounds and desktop alerts for as long as OBS is connected."
            checked={obs.doNotDisturbWhileConnected}
            onCheckedChange={(doNotDisturbWhileConnected) =>
              updateObs({ doNotDisturbWhileConnected })
            }
          />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="WebSocket server"
        description="These need to match the server settings in OBS."
      >
        <SettingsGroup>
          <ConnectionField
            label="Password"
            description="Stored in this browser only. Leave empty if OBS doesn't use authentication."
            value={obs.password}
            secret
            onCommit={(password) => updateObs({ password })}
          />
          <ConnectionField
            label="Address"
            value={obs.host}
            placeholder={OBS_DEFAULT_HOST}
            validate={isValidObsHost}
            error="Enter an IP address or hostname without a protocol or port."
            onCommit={(host) => updateObs({ host: normalizeObsHost(host) })}
          />
          <ConnectionField
            label="Port"
            value={String(obs.port)}
            placeholder={String(OBS_DEFAULT_PORT)}
            inputMode="numeric"
            validate={(value) =>
              /^\d+$/.test(value) && isValidObsPort(Number(value))
            }
            error={`Enter a port between ${OBS_PORT_MIN} and ${OBS_PORT_MAX}.`}
            onCommit={(port) => updateObs({ port: Number(port) })}
          />
        </SettingsGroup>
      </SettingsSection>

      <SettingsCallout title="Setting up OBS">
        <ol className="list-decimal space-y-0.5 pl-4">
          <li>
            In OBS, open <strong>Tools</strong>, then{" "}
            <strong>WebSocket Server Settings</strong>.
          </li>
          <li>
            Turn on <strong>Enable WebSocket server</strong> and keep{" "}
            <strong>Enable Authentication</strong> on.
          </li>
          <li>
            Select <strong>Show Connect Info</strong>, then copy the password
            into the field above.
          </li>
        </ol>
      </SettingsCallout>
    </SettingsTab>
  )
}
