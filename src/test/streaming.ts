import type { TwitchChatMessage } from "@/lib/twitch/chat/chat"

export function createFakeChatMessageForTest(
  id: string,
  partial: Partial<TwitchChatMessage> = {}
): TwitchChatMessage {
  return {
    id,
    channel: "streamer",
    roomId: "100",
    sourceRoomId: null,
    userId: "1",
    userName: "chatter",
    displayName: "Chatter",
    text: "hello",
    color: null,
    receivedAt: "2026-01-01T00:00:00.000Z",
    badges: [],
    badgeInfo: [],
    emotes: [],
    gifs: [],
    reply: null,
    bits: null,
    deletedAt: null,
    flags: {
      isBroadcaster: false,
      isModerator: false,
      isSubscriber: false,
      isVip: false,
      isFirst: false,
      isAction: false,
    },
    ...partial,
  }
}
