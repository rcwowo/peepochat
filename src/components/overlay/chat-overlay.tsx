import * as React from "react"
import { CornerDownRight } from "lucide-react"

import { OverlayMessageBody } from "@/components/overlay/overlay-message-body"
import { useChatFontFamily } from "@/hooks/chat-ui/use-chat-font"
import { getChatPresentationStyle } from "@/lib/chat/presentation/presentation-style"
import { getReadableColorOnBackground } from "@/lib/chat/presentation/username"
import {
  OVERLAY_FADE_OUT_MS,
  type DisplayedOverlayMessage,
} from "@/lib/streaming/chat-overlay-state"
import type { OverlayMessage } from "@/lib/streaming/protocol"
import type { ChatOverlayAppearance } from "@/lib/streaming/streaming-config"

const OVERLAY_ENTER_MS = 200
const OVERLAY_BACKDROP = "#000000"

function getOverlayNameColor(color: string | null): string | undefined {
  return color
    ? (getReadableColorOnBackground(color, OVERLAY_BACKDROP) ?? undefined)
    : undefined
}

function getMessageAnimation(
  ageOnArrivalMs: number,
  appearance: ChatOverlayAppearance
): string | undefined {
  if (!appearance.animationsEnabled) {
    return undefined
  }

  const animations: string[] = []
  if (ageOnArrivalMs === 0) {
    animations.push(`chat-overlay-enter ${OVERLAY_ENTER_MS}ms ease-out`)
  }
  if (appearance.messageDurationSeconds > 0) {
    const delayMs = appearance.messageDurationSeconds * 1000 - ageOnArrivalMs
    animations.push(
      `chat-overlay-exit ${OVERLAY_FADE_OUT_MS}ms ease-in ${delayMs}ms forwards`
    )
  }
  return animations.length > 0 ? animations.join(", ") : undefined
}

function getTopFadeStyle(
  topFadePercent: number
): React.CSSProperties | undefined {
  if (topFadePercent === 0) {
    return undefined
  }
  const maskImage = `linear-gradient(to bottom, transparent, black ${topFadePercent}%)`
  return { maskImage, WebkitMaskImage: maskImage }
}

function OverlayBadges({ message }: { message: OverlayMessage }) {
  const { badges, sourceChannel } = message
  if (badges.length === 0 && !sourceChannel) {
    return null
  }

  return (
    <span className="mr-1 inline-flex items-center gap-[0.15em] align-middle">
      {sourceChannel?.profileImageUrl ? (
        <img
          className="chat-badge-source inline-block align-middle"
          src={sourceChannel.profileImageUrl}
          alt={sourceChannel.displayName}
        />
      ) : null}
      {badges.map((badge) => (
        <img
          key={badge.id}
          className="chat-badge inline-block align-middle"
          src={badge.imageUrl}
          alt={badge.title}
        />
      ))}
    </span>
  )
}

function OverlayMessageRowInner({
  message,
  ageOnArrivalMs,
  appearance,
}: {
  message: OverlayMessage
  ageOnArrivalMs: number
  appearance: ChatOverlayAppearance
}) {
  const nameColor = getOverlayNameColor(message.color)

  return (
    <div
      className="chat-overlay-message"
      style={{
        animation: getMessageAnimation(ageOnArrivalMs, appearance),
        backgroundColor: `rgb(0 0 0 / ${appearance.backgroundOpacity}%)`,
      }}
    >
      {appearance.repliesEnabled && message.reply ? (
        <div className="chat-overlay-reply">
          <CornerDownRight
            className="size-[1em] shrink-0 scale-x-[-1]"
            aria-hidden
          />
          <span className="truncate">
            <span
              className="font-bold"
              style={{ color: getOverlayNameColor(message.reply.color) }}
            >
              {message.reply.displayName}
            </span>
            : {message.reply.text}
          </span>
        </div>
      ) : null}
      {appearance.badgesEnabled ? <OverlayBadges message={message} /> : null}
      <span className="font-bold" style={{ color: nameColor }}>
        {message.displayName}
      </span>
      {message.isAction ? " " : <span className="chat-colon">: </span>}
      <span
        className={message.isAction ? "italic" : undefined}
        style={message.isAction ? { color: nameColor } : undefined}
      >
        <OverlayMessageBody
          message={message}
          gifsEnabled={appearance.gifsEnabled}
        />
      </span>
    </div>
  )
}

const OverlayMessageRow = React.memo(OverlayMessageRowInner)

export function ChatOverlay({
  appearance,
  messages,
}: {
  appearance: ChatOverlayAppearance
  messages: DisplayedOverlayMessage[]
}) {
  const fontFamily = useChatFontFamily(appearance.fontFamily)
  const style = React.useMemo(
    () => ({
      ...getChatPresentationStyle(
        {
          fontSizePx: appearance.fontSizePx,
          emoteScale: appearance.fontSizePx,
        },
        fontFamily
      ),
      ...getTopFadeStyle(appearance.topFadePercent),
    }),
    [appearance.fontSizePx, appearance.topFadePercent, fontFamily]
  )

  return (
    <div
      className="chat-overlay"
      data-text-style={appearance.textStyle}
      style={style}
    >
      {messages.map(({ message, ageOnArrivalMs }) => (
        <OverlayMessageRow
          key={message.id}
          message={message}
          ageOnArrivalMs={ageOnArrivalMs}
          appearance={appearance}
        />
      ))}
    </div>
  )
}
