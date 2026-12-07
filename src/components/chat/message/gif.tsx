import * as React from "react"

import type { TwitchChatGif } from "@/lib/twitch/chat/chat"

type GifDimensions = {
  width: number
  height: number
}

const MAX_CACHED_GIF_DIMENSIONS = 512
const gifDimensionsCache = new Map<string, GifDimensions>()

function rememberGifDimensions(url: string, width: number, height: number) {
  if (width <= 0 || height <= 0) {
    return
  }
  if (
    !gifDimensionsCache.has(url) &&
    gifDimensionsCache.size >= MAX_CACHED_GIF_DIMENSIONS
  ) {
    const oldest = gifDimensionsCache.keys().next().value
    if (oldest !== undefined) {
      gifDimensionsCache.delete(oldest)
    }
  }
  gifDimensionsCache.set(url, { width, height })
}

export function ChatGif({ gif, label }: { gif: TwitchChatGif; label: string }) {
  const [dimensions, setDimensions] = React.useState<GifDimensions | null>(
    () => gifDimensionsCache.get(gif.url) ?? null
  )
  const [settled, setSettled] = React.useState(() =>
    gifDimensionsCache.has(gif.url)
  )

  const resolvedDimensions =
    dimensions ?? gifDimensionsCache.get(gif.url) ?? null
  const wrapperStyle: React.CSSProperties | undefined = resolvedDimensions
    ? {
        aspectRatio: `${resolvedDimensions.width} / ${resolvedDimensions.height}`,
        height: `min(${resolvedDimensions.height}px, var(--chat-gif-max-height))`,
      }
    : !settled
      ? {
          minHeight: "var(--chat-gif-max-height)",
        }
      : undefined

  return (
    <span className="chat-gif" style={wrapperStyle}>
      <img
        src={gif.url}
        alt={label}
        width={resolvedDimensions?.width}
        height={resolvedDimensions?.height}
        loading="eager"
        decoding="async"
        onLoad={(event) => {
          const img = event.currentTarget
          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            rememberGifDimensions(gif.url, img.naturalWidth, img.naturalHeight)
            setDimensions((current) =>
              current &&
              current.width === img.naturalWidth &&
              current.height === img.naturalHeight
                ? current
                : { width: img.naturalWidth, height: img.naturalHeight }
            )
          }
          setSettled(true)
        }}
        onError={() => {
          setSettled(true)
        }}
      />
    </span>
  )
}
