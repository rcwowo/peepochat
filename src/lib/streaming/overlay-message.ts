import type { ChatSourceChannelBadge } from "@/components/chat/message/badge"
import type { ResolvedChatBadge } from "@/lib/chat/presentation/badges"
import { getReplyDisplayContent } from "@/lib/chat/threads/strip-reply-mention"
import type { ResolvedMemberBadge } from "@/lib/rcw/badges"
import type {
  OverlayBadge,
  OverlayEmote,
  OverlayMessage,
} from "@/lib/streaming/protocol"
import type { ChatOverlayConfig } from "@/lib/streaming/streaming-config"
import type { TwitchChatMessage, TwitchEmote } from "@/lib/twitch/chat/chat"

export type OverlayMessageContext = {
  badges: ResolvedChatBadge[]
  memberBadge: ResolvedMemberBadge | null
  sourceChannel: ChatSourceChannelBadge | null
}

function toOverlayEmoteBase(emote: TwitchEmote) {
  return {
    id: emote.id,
    code: emote.code,
    provider: emote.provider,
    imageUrl: emote.imageUrl,
    start: emote.start,
    end: emote.end,
  }
}

function toOverlayEmote(emote: TwitchEmote): OverlayEmote {
  return {
    ...toOverlayEmoteBase(emote),
    ...(emote.cheermote ? { cheermote: { ...emote.cheermote } } : {}),
    ...(emote.overlays?.length
      ? { overlays: emote.overlays.map(toOverlayEmoteBase) }
      : {}),
  }
}

export function createOverlayMessage(
  message: TwitchChatMessage,
  { badges, memberBadge, sourceChannel }: OverlayMessageContext
): OverlayMessage {
  const content = getReplyDisplayContent(
    message.text,
    message.emotes,
    message.reply,
    message.gifs
  )
  const overlayBadges: OverlayBadge[] = badges.map((badge) => ({
    id: badge.id,
    title: badge.title,
    imageUrl: badge.imageUrl2x || badge.imageUrl,
  }))
  if (memberBadge) {
    overlayBadges.push({
      id: `member:${memberBadge.id}`,
      title: memberBadge.title,
      imageUrl: memberBadge.imageUrl,
    })
  }

  return {
    id: message.id,
    userId: message.userId,
    userName: message.userName,
    displayName: message.displayName || message.userName,
    color: message.color,
    text: content.text,
    isAction: message.flags.isAction,
    emotes: content.emotes.map(toOverlayEmote),
    gifs: content.gifs.map(({ id, url, start, end }) => ({
      id,
      url,
      start,
      end,
    })),
    badges: overlayBadges,
    sourceChannel,
    reply: message.reply
      ? {
          displayName:
            message.reply.parentDisplayName || message.reply.parentUserName,
          color: message.reply.parentColor,
          text: message.reply.parentBody,
        }
      : null,
  }
}

export function isOverlayMessageVisible(
  message: OverlayMessage,
  filters: Pick<ChatOverlayConfig, "hideCommands" | "hiddenUsers">
): boolean {
  if (filters.hideCommands && /^![^\s!]/.test(message.text)) {
    return false
  }
  return !filters.hiddenUsers.includes(message.userName.toLowerCase())
}
