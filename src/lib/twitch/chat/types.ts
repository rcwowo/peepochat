import type { TwitchChatModes } from "@/lib/chat/room/modes"
import type { ChannelProfileHint } from "@/lib/chat/emotes/catalog"
import type {
  TwitchBadge,
  TwitchChatMessage,
  TwitchEmote,
  TwitchSystemMessage,
} from "@/lib/twitch/chat/chat"

export type TwitchAutomodHeldStatus =
  "pending" | "approved" | "denied" | "expired"

export type TwitchAutomodHeldMessage = {
  id: string
  messageId: string
  channel: string
  roomId: string | null
  userId: string
  userName: string
  displayName: string
  text: string
  emotes: TwitchEmote[]
  badges: TwitchBadge[]
  color: string | null
  bits: number | null
  receivedAt: string
  heldAt: string
  status: TwitchAutomodHeldStatus
}

export type TwitchSuspiciousUserStatus = "monitored" | "restricted"

export type TwitchSuspiciousUserMessage = {
  id: string
  messageId: string
  channel: string
  roomId: string | null
  userId: string
  userName: string
  displayName: string
  text: string
  emotes: TwitchEmote[]
  badges: TwitchBadge[]
  color: string | null
  bits: number | null
  receivedAt: string
  status: TwitchSuspiciousUserStatus
  deletedAt: string | null
}

export type TwitchTimelineItem =
  | { kind: "chat"; message: TwitchChatMessage; isHistorical?: boolean }
  | { kind: "system"; message: TwitchSystemMessage; isHistorical?: boolean }
  | {
      kind: "automod"
      message: TwitchAutomodHeldMessage
      isHistorical?: boolean
    }
  | {
      kind: "suspicious"
      message: TwitchSuspiciousUserMessage
      isHistorical?: boolean
    }

export type TwitchChatRoomState = {
  login: string
  roomId: string | null
  joined: boolean
  joining: boolean
  chatModes: TwitchChatModes
  timeline: TwitchTimelineItem[]
}

export type TwitchChatModerationEvent =
  | { kind: "message"; channel: string; messageId: string }
  | {
      kind: "user"
      channel: string
      userId: string | null
      userName: string | null
    }
  | { kind: "clear"; channel: string }

export type TwitchSelfChatState = {
  channel: string
  roomId: string | null
  displayName: string
  color: string | null
  badges: TwitchBadge[]
  isBroadcaster: boolean
  isModerator: boolean
  isSubscriber: boolean
  isVip: boolean
}

export type TwitchChatEmoteLoadContext = {
  accessToken?: string
  clientId?: string
  userId?: string
  userLogin?: string
  userDisplayName?: string
  channelHints?: ChannelProfileHint[]
}
