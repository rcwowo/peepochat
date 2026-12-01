import { buildTwitchEmoteCdnUrl } from "@/lib/twitch/auth/api"
import type { OverlayEmote } from "@/lib/streaming/protocol"

export function getOverlayEmoteUrl(
  emote: Pick<OverlayEmote, "id" | "provider" | "imageUrl">
): string {
  switch (emote.provider) {
    case "twitch":
      return buildTwitchEmoteCdnUrl(emote.id, "default", "dark", "3.0")
    case "7tv":
    case "bttv":
      return emote.imageUrl.replace("/1x.", "/3x.")
    case "ffz":
      return emote.imageUrl
  }
}
