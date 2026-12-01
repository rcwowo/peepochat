import * as React from "react"
import {
  BadgeCheckIcon,
  CopyIcon,
  CornerUpLeftIcon,
  ImageIcon,
  SparklesIcon,
  ZapIcon,
} from "lucide-react"
import { toast } from "sonner"

import { FontFamilySettingRow } from "@/components/settings/font-family-setting-row"
import {
  SettingsDeferredSliderRow,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSegmented,
  SettingsSelectRow,
  SettingsSwitchRow,
  SettingsTab,
} from "@/components/settings/settings-primitives"
import { TtsLineListField } from "@/components/settings/tts/tts-settings-shared"
import { Button } from "@/components/ui/button"
import { useStreamingSettings } from "@/hooks/streaming/use-streaming-settings"
import { usePeepochatSettings } from "@/lib/peepochat/peepochat-context"
import { buildChatOverlayLink } from "@/lib/streaming/overlay-link"
import {
  normalizeOverlayUserList,
  OVERLAY_BACKGROUND_OPACITY_MAX,
  OVERLAY_BACKGROUND_OPACITY_MIN,
  OVERLAY_FONT_SIZE_MAX,
  OVERLAY_FONT_SIZE_MIN,
  OVERLAY_MAX_MESSAGES_MAX,
  OVERLAY_MAX_MESSAGES_MIN,
  OVERLAY_MESSAGE_DURATION_MAX,
  OVERLAY_MESSAGE_DURATION_MIN,
  OVERLAY_TOP_FADE_MAX,
  OVERLAY_TOP_FADE_MIN,
} from "@/lib/streaming/streaming-config"

const OWN_CHANNEL_VALUE = "__own__"

export function ChatOverlayTab({
  onOpenObsConnection,
}: {
  onOpenObsConnection: () => void
}) {
  const { account, channels } = usePeepochatSettings()
  const { streaming, updateChatOverlay } = useStreamingSettings()
  const { obs, chatOverlay } = streaming

  const channelOptions = React.useMemo(() => {
    const options = [
      {
        value: OWN_CHANNEL_VALUE,
        label: account ? `Your channel (${account.login})` : "Your channel",
      },
      ...channels.map((channel) => ({
        value: channel.login,
        label: channel.displayName || channel.login,
      })),
    ]
    const { channelLogin } = chatOverlay
    if (
      channelLogin &&
      !options.some((option) => option.value === channelLogin)
    ) {
      options.push({ value: channelLogin, label: channelLogin })
    }
    return options
  }, [account, channels, chatOverlay])

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(
        buildChatOverlayLink(window.location.origin, obs)
      )
      toast.success("Overlay link copied.", {
        description: obs.password
          ? "It contains your OBS password, so don't show it on stream."
          : undefined,
      })
    } catch {
      toast.error("Couldn't copy the overlay link.")
    }
  }

  return (
    <SettingsTab>
      <SettingsSection
        title="Add to OBS"
        description="Add a browser source in OBS and paste the link as its URL. Copy it again if you change the OBS address, port, or password."
      >
        <SettingsGroup>
          {obs.enabled ? (
            <SettingsRow
              title="Overlay link"
              description={
                obs.password
                  ? "Contains your OBS password. Don't share it or show it on stream."
                  : "Anyone with access to your OBS can use this link."
              }
              control={
                <Button size="sm" onClick={() => void copyLink()}>
                  <CopyIcon className="size-3.5" />
                  Copy link
                </Button>
              }
            />
          ) : (
            <SettingsRow
              title="Connect to OBS first"
              description="The overlay gets its messages through OBS."
              control={
                <Button size="sm" onClick={onOpenObsConnection}>
                  Set up connection
                </Button>
              }
            />
          )}
          <SettingsSelectRow
            title="Channel"
            description="Peepochat joins this channel even if it isn't in your sidebar."
            value={chatOverlay.channelLogin || OWN_CHANNEL_VALUE}
            onChange={(value) =>
              updateChatOverlay({
                channelLogin: value === OWN_CHANNEL_VALUE ? "" : value,
              })
            }
            options={channelOptions}
          />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Appearance">
        <SettingsGroup>
          <FontFamilySettingRow
            key={chatOverlay.fontFamily}
            fontFamily={chatOverlay.fontFamily}
            onCommit={(fontFamily) => updateChatOverlay({ fontFamily })}
          />
          <SettingsDeferredSliderRow
            title="Font size"
            description="Emotes and badges scale with the text."
            value={chatOverlay.fontSizePx}
            formatValue={(value) => `${value}px`}
            min={OVERLAY_FONT_SIZE_MIN}
            max={OVERLAY_FONT_SIZE_MAX}
            onCommit={(fontSizePx) => updateChatOverlay({ fontSizePx })}
          />
          <SettingsDeferredSliderRow
            title="Message background"
            value={chatOverlay.backgroundOpacity}
            formatValue={(value) => `${value}%`}
            min={OVERLAY_BACKGROUND_OPACITY_MIN}
            max={OVERLAY_BACKGROUND_OPACITY_MAX}
            onCommit={(backgroundOpacity) =>
              updateChatOverlay({ backgroundOpacity })
            }
          />
          <SettingsDeferredSliderRow
            title="Fade top"
            description="Fade messages out as they reach the top of the overlay."
            value={chatOverlay.topFadePercent}
            formatValue={(value) => (value === 0 ? "Off" : `${value}%`)}
            min={OVERLAY_TOP_FADE_MIN}
            max={OVERLAY_TOP_FADE_MAX}
            onCommit={(topFadePercent) => updateChatOverlay({ topFadePercent })}
          />
          <SettingsRow
            title="Text style"
            control={
              <SettingsSegmented
                value={chatOverlay.textStyle}
                onChange={(textStyle) => updateChatOverlay({ textStyle })}
                options={[
                  { value: "plain", label: "Plain" },
                  { value: "shadow", label: "Shadow" },
                  { value: "outline", label: "Outline" },
                ]}
              />
            }
          />
          <SettingsSwitchRow
            icon={SparklesIcon}
            title="Animations"
            description="Slide new messages in and fade old ones out."
            checked={chatOverlay.animationsEnabled}
            onCheckedChange={(animationsEnabled) =>
              updateChatOverlay({ animationsEnabled })
            }
          />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Messages">
        <SettingsGroup>
          <SettingsDeferredSliderRow
            title="Max messages"
            value={chatOverlay.maxMessages}
            min={OVERLAY_MAX_MESSAGES_MIN}
            max={OVERLAY_MAX_MESSAGES_MAX}
            onCommit={(maxMessages) => updateChatOverlay({ maxMessages })}
          />
          <SettingsDeferredSliderRow
            title="Hide messages after"
            value={chatOverlay.messageDurationSeconds}
            formatValue={(value) => (value === 0 ? "Never" : `${value}s`)}
            min={OVERLAY_MESSAGE_DURATION_MIN}
            max={OVERLAY_MESSAGE_DURATION_MAX}
            onCommit={(messageDurationSeconds) =>
              updateChatOverlay({ messageDurationSeconds })
            }
          />
          <SettingsSwitchRow
            icon={BadgeCheckIcon}
            title="Badges"
            checked={chatOverlay.badgesEnabled}
            onCheckedChange={(badgesEnabled) =>
              updateChatOverlay({ badgesEnabled })
            }
          />
          <SettingsSwitchRow
            icon={CornerUpLeftIcon}
            title="Replies"
            description="Show the message that's being replied to."
            checked={chatOverlay.repliesEnabled}
            onCheckedChange={(repliesEnabled) =>
              updateChatOverlay({ repliesEnabled })
            }
          />
          <SettingsSwitchRow
            icon={ImageIcon}
            title="GIFs"
            description="Show GIFs sent by Tier 2 and Tier 3 subscribers."
            checked={chatOverlay.gifsEnabled}
            onCheckedChange={(gifsEnabled) =>
              updateChatOverlay({ gifsEnabled })
            }
          />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="Filters"
        description="Deleted messages, and messages from timed out or banned users, are always removed."
      >
        <SettingsGroup>
          <SettingsSwitchRow
            icon={ZapIcon}
            title="Hide commands"
            description="Skip messages that start with !."
            checked={chatOverlay.hideCommands}
            onCheckedChange={(hideCommands) =>
              updateChatOverlay({ hideCommands })
            }
          />
          <TtsLineListField
            label="Hidden users"
            description="One username per line."
            values={chatOverlay.hiddenUsers}
            placeholder={"nightbot\nstreamelements"}
            onCommit={(hiddenUsers) =>
              updateChatOverlay({
                hiddenUsers: normalizeOverlayUserList(hiddenUsers),
              })
            }
          />
        </SettingsGroup>
      </SettingsSection>
    </SettingsTab>
  )
}
