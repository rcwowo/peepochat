import * as React from "react"

import { ChatCheermote } from "@/components/chat/message/cheermote"
import { ChatGif } from "@/components/chat/message/gif"
import { CHAT_BASE_EMOTE_SIZE_PX } from "@/lib/chat/presentation/presentation-style"
import { getMessageBodyTokens } from "@/lib/chat/presentation/message-body-tokens"
import { getOverlayEmoteUrl } from "@/lib/streaming/overlay-emote"
import type { OverlayEmote, OverlayMessage } from "@/lib/streaming/protocol"

function OverlayEmoteImage({
  emote,
  alt,
  className,
}: {
  emote: OverlayEmote
  alt: string
  className?: string
}) {
  return (
    <img
      className={className}
      src={getOverlayEmoteUrl(emote)}
      alt={alt}
      width={CHAT_BASE_EMOTE_SIZE_PX}
      height={CHAT_BASE_EMOTE_SIZE_PX}
      loading="eager"
      decoding="async"
      onError={(event) => {
        const img = event.currentTarget
        if (emote.imageUrl && img.src !== emote.imageUrl) {
          img.src = emote.imageUrl
        }
      }}
    />
  )
}

function OverlayMessageBodyInner({
  message,
  gifsEnabled,
}: {
  message: OverlayMessage
  gifsEnabled: boolean
}) {
  const { text, emotes, gifs } = message

  return getMessageBodyTokens(text, emotes, gifs).map((token) => {
    switch (token.kind) {
      case "gif":
        return gifsEnabled ? (
          <React.Fragment key={`g-${token.gif.start}`}>
            <br />
            <ChatGif
              gif={token.gif}
              label={text.slice(token.gif.start, token.gif.end + 1)}
            />
          </React.Fragment>
        ) : null
      case "emote": {
        const { emote } = token
        const label = text.slice(emote.start, emote.end + 1)
        if (emote.cheermote) {
          return (
            <ChatCheermote
              key={`c-${emote.start}`}
              imageUrl={emote.imageUrl}
              amount={emote.cheermote.amount}
              color={emote.cheermote.color}
              label={label}
            />
          )
        }
        return (
          <span key={`e-${emote.start}`} className="chat-emote">
            <OverlayEmoteImage emote={emote} alt={label} />
            {emote.overlays?.map((overlay) => (
              <OverlayEmoteImage
                key={`${overlay.id}-${overlay.start}`}
                className="chat-emote-overlay"
                emote={overlay}
                alt=""
              />
            ))}
          </span>
        )
      }
      case "mention":
        return (
          <span key={`m-${token.start}`} className="font-bold">
            {text.slice(token.start, token.end)}
          </span>
        )
      case "url":
        return <span key={`u-${token.start}`}>{token.url}</span>
      case "text":
        return (
          <span key={`t-${token.start}`}>
            {text.slice(token.start, token.end)}
          </span>
        )
    }
  })
}

export const OverlayMessageBody = React.memo(OverlayMessageBodyInner)
