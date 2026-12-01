import { z } from "zod"

import { migrateChatFontFamilyInput } from "@/lib/chat/presentation/fonts"
import {
  createDefaultSplitLayout,
  normalizeSplitLayout,
  type ChatSplitLayoutChild,
  type ChatSplitLayoutNode,
} from "@/lib/chat/layout/split-layout"
import {
  CHANNEL_ORDER_PREFIX,
  normalizeSidebarOrder,
  SPLIT_ORDER_PREFIX,
} from "@/lib/sidebar/sidebar-order"
import { normalizeChannelLogin } from "@/lib/twitch/channel/channel"
import { listEmbeddedCustomSounds } from "@/lib/highlights/custom-sounds"
import {
  createDefaultTtsConfig,
  normalizeLookupValue,
  normalizeTtsConfig,
  type TtsConfig,
  type TtsVoiceAssignment,
} from "@/lib/tts/tts-config"
import {
  getAllVoiceAssignments,
  listSoundEffectAudioBackups,
  type TtsSoundEffectAudioBackup,
} from "@/lib/tts/tts-db"
import {
  createDefaultStreamingConfig,
  mergeRestoredStreamingConfig,
  normalizeStreamingConfig,
  sanitizeStreamingConfigForExport,
  type StreamingConfig,
} from "@/lib/streaming/streaming-config"
import {
  createDefaultMessageQuickActionOrder,
  normalizeMessageQuickActionOrder,
  type MessageQuickActionId,
} from "@/lib/chat/message-quick-actions"
import {
  NICKNAME_MAX_LENGTH,
  isValidNickname,
  isValidTwitchLogin,
} from "@/lib/chat/nicknames"

export const PEEPOCHAT_STORAGE_KEY = "peepochat::config"
/** Copy of the previous known-good config, used to recover corrupt writes. */
export const PEEPOCHAT_BACKUP_STORAGE_KEY = "peepochat::config-backup"
export const PEEPOCHAT_SCHEMA_VERSION = 1

export const LIVE_MESSAGES_PER_CHANNEL_MIN = 20
export const LIVE_MESSAGES_PER_CHANNEL_MAX = 500
export const LIVE_MESSAGES_PER_CHANNEL_DEFAULT = 60
export const CHAT_FONT_SIZE_MIN = 10
export const CHAT_FONT_SIZE_MAX = 24
export const CHAT_FONT_SIZE_DEFAULT = 13
export const CHAT_EMOTE_SCALE_MIN = 10
export const CHAT_EMOTE_SCALE_MAX = 24
export const CHAT_EMOTE_SCALE_DEFAULT = 13
export const PLAYER_DESKTOP_SIZE_MIN = 1
export const PLAYER_DESKTOP_SIZE_MAX = 99
export const PLAYER_DESKTOP_SIZE_DEFAULT = PLAYER_DESKTOP_SIZE_MAX
export const PLAYER_CHAT_MIN_WIDTH_PX = 340
export const PEEPOCHAT_APP_VERSION: string =
  typeof __APP_VERSION__ === "undefined" ? "" : __APP_VERSION__

const messageTimestampFormatSchema = z
  .enum(["24-hour", "12-hour", "12-hour-meridiem", "none"])
  .default("24-hour")

const chatFontFamilySchema = z.string().max(200).default("")

const chatEmotesSchema = z.object({
  bttvEnabled: z.boolean().default(true),
  ffzEnabled: z.boolean().default(true),
  seventvEnabled: z.boolean().default(true),
  showUnlistedEmotes: z.boolean().default(true),
  zeroWidthEmotesEnabled: z.boolean().default(true),
  liveEmoteUpdatesEnabled: z.boolean().default(true),
})

const chatBadgesSchema = z.object({
  twitchEnabled: z.boolean().default(true),
  owoMemberEnabled: z.boolean().default(true),
})

const messageQuickActionsSchema = z.object({
  copyEnabled: z.boolean().default(true),
  replyEnabled: z.boolean().default(true),
  deleteEnabled: z.boolean().default(true),
  timeoutEnabled: z.boolean().default(false),
  banEnabled: z.boolean().default(false),
  order: z
    .unknown()
    .transform((value): MessageQuickActionId[] =>
      normalizeMessageQuickActionOrder(value)
    ),
})

const userCardSchema = z.object({
  infoCardsEnabled: z.boolean().default(true),
  recentMessagesEnabled: z.boolean().default(true),
  moderationActionsEnabled: z.boolean().default(true),
})

const deletedMessagesBehaviorSchema = z
  .enum(["remove", "strikethrough", "show-on-hover"])
  .default("strikethrough")

const gifMessageAppearanceSchema = z
  .enum(["display", "links", "disabled"])
  .default("display")

const chatModesVisibilitySchema = z
  .enum(["always", "when-permitted", "hidden"])
  .default("when-permitted")

const chatStreamInfoSchema = z.object({
  viewerCountEnabled: z.boolean().default(true),
  titleEnabled: z.boolean().default(true),
  categoryEnabled: z.boolean().default(false),
  uptimeEnabled: z.boolean().default(true),
})

const chatSchema = z.object({
  messageTimestampFormat: messageTimestampFormatSchema,
  recentMessagesEnabled: z.boolean().default(true),
  keepChatViewsMounted: z.boolean().default(true),
  alternatingRowBackgrounds: z.boolean().default(false),
  messageSeparators: z.boolean().default(false),
  fontFamily: chatFontFamilySchema,
  fontSizePx: z
    .number()
    .int()
    .min(CHAT_FONT_SIZE_MIN)
    .max(CHAT_FONT_SIZE_MAX)
    .default(CHAT_FONT_SIZE_DEFAULT),
  emoteScale: z
    .number()
    .int()
    .min(CHAT_EMOTE_SCALE_MIN)
    .max(CHAT_EMOTE_SCALE_MAX)
    .default(CHAT_EMOTE_SCALE_DEFAULT),
  linkEmoteScaleToFontSize: z.boolean().default(true),
  maxLiveMessagesPerChannel: z
    .number()
    .int()
    .min(LIVE_MESSAGES_PER_CHANNEL_MIN)
    .max(LIVE_MESSAGES_PER_CHANNEL_MAX)
    .default(LIVE_MESSAGES_PER_CHANNEL_DEFAULT),
  messageQuickActions: messageQuickActionsSchema,
  userCard: userCardSchema.default({
    infoCardsEnabled: true,
    recentMessagesEnabled: true,
    moderationActionsEnabled: true,
  }),
  deletedMessagesBehavior: deletedMessagesBehaviorSchema,
  gifMessageAppearance: gifMessageAppearanceSchema,
  chatModesVisibility: chatModesVisibilitySchema,
  clearChatWhenInstructed: z.boolean().default(true),
  hideBlockedUsers: z.boolean().default(true),
  showSuspiciousActivity: z.boolean().default(true),
  emotes: chatEmotesSchema,
  badges: chatBadgesSchema,
  streamInfo: chatStreamInfoSchema.default({
    viewerCountEnabled: true,
    titleEnabled: true,
    categoryEnabled: false,
    uptimeEnabled: true,
  }),
})

const highlightPingRuleSchema = z.object({
  id: z.string().min(1),
  pattern: z.string().max(500),
  enabled: z.boolean().default(true),
  notify: z.boolean().default(true),
})

const highlightsSchema = z.object({
  unreadIndicatorsEnabled: z.boolean().default(true),
  liveIndicatorsEnabled: z.boolean().default(true),
  livePushNotificationsEnabled: z.boolean().default(false),
  pingPushNotificationsEnabled: z.boolean().default(true),
  doNotDisturbEnabled: z.boolean().default(false),
  pingOnUsernameMention: z.boolean().default(true),
  highlightPingedMessages: z.boolean().default(true),
  useDefaultSounds: z.boolean().default(true),
  pingSoundCustomId: z.string().nullable().default(null),
  liveSoundCustomId: z.string().nullable().default(null),
  pings: z.array(highlightPingRuleSchema).default([]),
})

const playerModeSchema = z.enum(["multi", "sidebar", "classic"])
const playerMultiAudioSchema = z.enum(["first", "all", "muted"])

const playerSchema = z
  .object({
    mode: playerModeSchema.default("multi"),
    multiAudio: playerMultiAudioSchema.default("first"),
    backgroundPlaybackEnabled: z.boolean().default(true),
    hideStreamInfoEnabled: z.boolean().default(false),
    desktopSizePercent: z
      .number()
      .min(PLAYER_DESKTOP_SIZE_MIN)
      .max(PLAYER_DESKTOP_SIZE_MAX)
      .default(PLAYER_DESKTOP_SIZE_DEFAULT),
  })
  .default({
    mode: "multi",
    multiAudio: "first",
    backgroundPlaybackEnabled: true,
    hideStreamInfoEnabled: false,
    desktopSizePercent: PLAYER_DESKTOP_SIZE_DEFAULT,
  })

const nicknameEntrySchema = z.object({
  login: z
    .string()
    .min(1)
    .refine(isValidTwitchLogin, "invalid Twitch username"),
  nickname: z
    .string()
    .max(NICKNAME_MAX_LENGTH)
    .refine(isValidNickname, "invalid nickname"),
})

const nicknamesSchema = z
  .object({
    entries: z.array(nicknameEntrySchema).default([]),
  })
  .default({ entries: [] })

const chatSplitLayoutNodeSchema: z.ZodType<ChatSplitLayoutNode> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("pane"),
      channel: z.string(),
    }),
    z.object({
      type: z.literal("split"),
      direction: z.enum(["row", "column"]),
      children: z.array(chatSplitLayoutChildSchema),
    }),
  ])
)

const chatSplitLayoutChildSchema: z.ZodType<ChatSplitLayoutChild> = z.object({
  node: chatSplitLayoutNodeSchema,
  size: z.number(),
})

const chatSplitSchema = z.object({
  id: z.string().min(1),
  channels: z.array(z.string()),
  unreadIndicatorEnabled: z.boolean().nullable().default(null),
  liveNotificationsEnabled: z.boolean().nullable().default(null),
  layout: chatSplitLayoutNodeSchema.optional().catch(undefined),
})

const chatLayoutSchema = z.object({
  activeSplitId: z.string().nullable(),
  splits: z.array(chatSplitSchema),
  sidebarOrder: z.array(z.string()).optional(),
})

export const twitchAccountSchema = z.object({
  id: z.string(),
  login: z.string(),
  displayName: z.string(),
  profileImageUrl: z.string().catch(""),
  bannerImageUrl: z.string().catch(""),
  accessToken: z.string(),
  clientId: z.string(),
  scopes: z.array(z.string()).default([]),
  accessTokenExpiresAt: z.number().optional(),
})

export const twitchChannelSchema = z.object({
  login: z.string(),
  displayName: z.string().optional(),
  profileImageUrl: z.string().optional(),
  unreadIndicatorEnabled: z.boolean().nullable().default(null),
  liveNotificationsEnabled: z.boolean().nullable().default(null),
})

const twitchSchema = z.object({
  account: twitchAccountSchema.nullable().catch(null),
  channels: z.array(twitchChannelSchema),
  activeChannelLogin: z.string(),
})

const appConfigSchema = z.object({
  schemaVersion: z.literal(PEEPOCHAT_SCHEMA_VERSION),
  updatedAt: z.string().min(1),
  twitch: twitchSchema,
  chat: chatSchema,
  layout: chatLayoutSchema,
  nicknames: nicknamesSchema,
  highlights: highlightsSchema.default({
    unreadIndicatorsEnabled: true,
    liveIndicatorsEnabled: true,
    livePushNotificationsEnabled: false,
    pingPushNotificationsEnabled: true,
    doNotDisturbEnabled: false,
    pingOnUsernameMention: true,
    highlightPingedMessages: true,
    useDefaultSounds: true,
    pingSoundCustomId: null,
    liveSoundCustomId: null,
    pings: [],
  }),
  player: playerSchema,
  tts: z.unknown().transform((value): TtsConfig => normalizeTtsConfig(value)),
  streaming: z
    .unknown()
    .transform((value): StreamingConfig => normalizeStreamingConfig(value)),
})

const backupEnvelopeSchema = z.object({
  app: z.literal("peepochat"),
  appVersion: z.string().min(1),
  exportedAt: z.string().min(1),
  schemaVersion: z.number().int().positive(),
  data: z.unknown(),
  embeddedSounds: z.array(z.unknown()).optional(),
  tts: z
    .object({
      assignments: z.array(z.unknown()).optional(),
      soundEffects: z.array(z.unknown()).optional(),
    })
    .optional()
    .catch(undefined),
})

export type HighlightPingRule = z.infer<typeof highlightPingRuleSchema>
export type HighlightsConfig = z.infer<typeof highlightsSchema>
export type PlayerConfig = z.infer<typeof playerSchema>
export type PlayerMode = z.infer<typeof playerModeSchema>
export type PlayerMultiAudio = z.infer<typeof playerMultiAudioSchema>
export type MessageTimestampFormat = z.infer<
  typeof messageTimestampFormatSchema
>
export type ChatFontFamilySetting = z.infer<typeof chatFontFamilySchema>
export type ChatEmotesConfig = z.infer<typeof chatEmotesSchema>
export type ChatBadgesConfig = z.infer<typeof chatBadgesSchema>
export type MessageQuickActionsConfig = z.infer<
  typeof messageQuickActionsSchema
>
export type UserCardConfig = z.infer<typeof userCardSchema>
export type DeletedMessagesBehavior = z.infer<
  typeof deletedMessagesBehaviorSchema
>
export type GifMessageAppearance = z.infer<typeof gifMessageAppearanceSchema>
export type ChatModesVisibility = z.infer<typeof chatModesVisibilitySchema>
export type ChatStreamInfoConfig = z.infer<typeof chatStreamInfoSchema>
export type ChatSplit = z.infer<typeof chatSplitSchema>
export type NicknameEntry = z.infer<typeof nicknameEntrySchema>
export type NicknamesConfig = z.infer<typeof nicknamesSchema>
export type {
  ChatSplitLayoutChild,
  ChatSplitLayoutNode,
  SplitLayoutDirection,
  SplitLayoutEdge,
} from "@/lib/chat/layout/split-layout"
export type ChatLayoutConfig = z.infer<typeof chatLayoutSchema>
export type ChatConfig = z.infer<typeof chatSchema>
export type TwitchAccount = z.infer<typeof twitchAccountSchema>
export type TwitchChannel = z.infer<typeof twitchChannelSchema>
export type TwitchConfig = z.infer<typeof twitchSchema>
export type AppConfig = z.infer<typeof appConfigSchema>
export type BackupEnvelope = z.infer<typeof backupEnvelopeSchema>
export type TwitchAccountBackup = Omit<
  TwitchAccount,
  "accessToken" | "clientId"
>
export type AppConfigBackup = Omit<AppConfig, "twitch"> & {
  twitch: Omit<TwitchConfig, "account"> & {
    account: TwitchAccountBackup | null
  }
}

export function createDefaultConfig(): AppConfig {
  return {
    schemaVersion: PEEPOCHAT_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    twitch: {
      account: null,
      channels: [],
      activeChannelLogin: "",
    },
    chat: {
      messageTimestampFormat: "24-hour",
      recentMessagesEnabled: true,
      keepChatViewsMounted: true,
      alternatingRowBackgrounds: false,
      messageSeparators: false,
      fontFamily: "",
      fontSizePx: CHAT_FONT_SIZE_DEFAULT,
      emoteScale: CHAT_EMOTE_SCALE_DEFAULT,
      linkEmoteScaleToFontSize: true,
      maxLiveMessagesPerChannel: LIVE_MESSAGES_PER_CHANNEL_DEFAULT,
      messageQuickActions: {
        copyEnabled: true,
        replyEnabled: true,
        deleteEnabled: true,
        timeoutEnabled: false,
        banEnabled: false,
        order: createDefaultMessageQuickActionOrder(),
      },
      userCard: {
        infoCardsEnabled: true,
        recentMessagesEnabled: true,
        moderationActionsEnabled: true,
      },
      deletedMessagesBehavior: "strikethrough",
      gifMessageAppearance: "display",
      chatModesVisibility: "when-permitted",
      clearChatWhenInstructed: true,
      hideBlockedUsers: true,
      showSuspiciousActivity: true,
      emotes: {
        bttvEnabled: true,
        ffzEnabled: true,
        seventvEnabled: true,
        showUnlistedEmotes: true,
        zeroWidthEmotesEnabled: true,
        liveEmoteUpdatesEnabled: true,
      },
      badges: {
        twitchEnabled: true,
        owoMemberEnabled: true,
      },
      streamInfo: {
        viewerCountEnabled: true,
        titleEnabled: true,
        categoryEnabled: false,
        uptimeEnabled: true,
      },
    },
    layout: {
      activeSplitId: null,
      splits: [],
      sidebarOrder: [],
    },
    highlights: {
      unreadIndicatorsEnabled: true,
      liveIndicatorsEnabled: true,
      livePushNotificationsEnabled: false,
      pingPushNotificationsEnabled: true,
      doNotDisturbEnabled: false,
      pingOnUsernameMention: true,
      highlightPingedMessages: true,
      useDefaultSounds: true,
      pingSoundCustomId: null,
      liveSoundCustomId: null,
      pings: [],
    },
    player: {
      mode: "multi",
      multiAudio: "first",
      backgroundPlaybackEnabled: true,
      hideStreamInfoEnabled: false,
      desktopSizePercent: PLAYER_DESKTOP_SIZE_DEFAULT,
    },
    nicknames: {
      entries: [],
    },
    tts: createDefaultTtsConfig(),
    streaming: createDefaultStreamingConfig(),
  }
}

export function isUnreadIndicatorEnabledForChannel(
  config: AppConfig,
  login: string
): boolean {
  const globalEnabled = config.highlights.unreadIndicatorsEnabled
  const channel = config.twitch.channels.find((c) => c.login === login)
  if (
    channel?.unreadIndicatorEnabled !== null &&
    channel?.unreadIndicatorEnabled !== undefined
  ) {
    return channel.unreadIndicatorEnabled
  }
  return globalEnabled
}

export function isUnreadIndicatorEnabledForSplit(
  config: AppConfig,
  splitId: string
): boolean {
  const globalEnabled = config.highlights.unreadIndicatorsEnabled
  const split = config.layout.splits.find((s) => s.id === splitId)
  if (
    split?.unreadIndicatorEnabled !== null &&
    split?.unreadIndicatorEnabled !== undefined
  ) {
    return split.unreadIndicatorEnabled
  }
  return globalEnabled
}

export function isLiveNotificationsEnabledForChannel(
  config: AppConfig,
  login: string
): boolean {
  const channel = config.twitch.channels.find((c) => c.login === login)
  if (
    channel?.liveNotificationsEnabled !== null &&
    channel?.liveNotificationsEnabled !== undefined
  ) {
    return channel.liveNotificationsEnabled
  }

  const split = config.layout.splits.find((entry) =>
    entry.channels.includes(login)
  )
  if (
    split?.liveNotificationsEnabled !== null &&
    split?.liveNotificationsEnabled !== undefined
  ) {
    return split.liveNotificationsEnabled
  }

  return config.highlights.livePushNotificationsEnabled
}

export function isLiveNotificationsEnabledForSplit(
  config: AppConfig,
  splitId: string
): boolean {
  const globalEnabled = config.highlights.livePushNotificationsEnabled
  const split = config.layout.splits.find((s) => s.id === splitId)
  if (
    split?.liveNotificationsEnabled !== null &&
    split?.liveNotificationsEnabled !== undefined
  ) {
    return split.liveNotificationsEnabled
  }
  return globalEnabled
}

export function getChatLayout(config: AppConfig): ChatLayoutConfig {
  return config.layout
}

export function normalizeSplitChannels(channels: string[]): string[] {
  return [
    ...new Set(
      channels.map((login) => login.trim().replace(/^#/, "").toLowerCase())
    ),
  ].filter(Boolean)
}

export function createSplitId() {
  return `split-${crypto.randomUUID()}`
}

export function createTwitchChannel(
  login: string,
  partial?: Omit<
    TwitchChannel,
    "login" | "unreadIndicatorEnabled" | "liveNotificationsEnabled"
  >
): TwitchChannel {
  return {
    login: login.trim().replace(/^#/, "").toLowerCase(),
    unreadIndicatorEnabled: null,
    liveNotificationsEnabled: null,
    ...partial,
  }
}

export function createChatSplit(
  channels: string[],
  id = createSplitId()
): ChatSplit {
  const normalizedChannels = normalizeSplitChannels(channels)
  return {
    id,
    channels: normalizedChannels,
    unreadIndicatorEnabled: null,
    liveNotificationsEnabled: null,
    layout: createDefaultSplitLayout(normalizedChannels),
  }
}

export function splitChannelsKey(channels: string[]) {
  return normalizeSplitChannels(channels).sort().join("\0")
}

export function findSplitByChannels(
  splits: ChatSplit[],
  channels: string[]
): ChatSplit | undefined {
  const key = splitChannelsKey(channels)
  return splits.find((split) => splitChannelsKey(split.channels) === key)
}

export function findSplitContainingChannel(
  splits: ChatSplit[],
  login: string
): ChatSplit | undefined {
  const normalized = normalizeChannelLogin(login)
  return splits.find((split) =>
    normalizeSplitChannels(split.channels).includes(normalized)
  )
}

export function getChannelsUsedInSplits(splits: ChatSplit[]): Set<string> {
  const used = new Set<string>()
  for (const split of splits) {
    for (const login of normalizeSplitChannels(split.channels)) {
      used.add(login)
    }
  }
  return used
}

export function getActiveSplit(config: AppConfig): ChatSplit | null {
  const { activeSplitId, splits } = config.layout
  if (!activeSplitId) {
    return null
  }

  return splits.find((split) => split.id === activeSplitId) ?? null
}

export function getActiveSplitChannels(config: AppConfig): string[] {
  const split = getActiveSplit(config)
  if (!split) {
    return []
  }

  return normalizeSplitChannels(split.channels)
}

export function isSplitViewActive(config: AppConfig): boolean {
  return getActiveSplitChannels(config).length >= 2
}

function coerceLayoutShape(input: unknown): ChatLayoutConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return createDefaultConfig().layout
  }

  const layout = input as Record<string, unknown>

  if (!Array.isArray(layout.splits)) {
    return createDefaultConfig().layout
  }

  return {
    activeSplitId:
      typeof layout.activeSplitId === "string" ? layout.activeSplitId : null,
    splits: layout.splits as ChatSplit[],
    sidebarOrder: Array.isArray(layout.sidebarOrder)
      ? (layout.sidebarOrder as string[])
      : [],
  }
}

export function getAccount(config: AppConfig): TwitchAccount | null {
  return config.twitch.account
}

export function getActiveChannelLogin(config: AppConfig): string {
  return config.twitch.activeChannelLogin.trim().replace(/^#/, "").toLowerCase()
}

export function hasStoredConfig(): boolean {
  if (typeof window === "undefined") return false
  return window.localStorage.getItem(PEEPOCHAT_STORAGE_KEY) !== null
}

export function hasAccount(config: AppConfig): boolean {
  const account = config.twitch.account
  return account !== null && account.accessToken.trim().length > 0
}

/** True when local settings exist but the Twitch session is missing. */
export function isLoggedOutWithSavedSetup(config: AppConfig): boolean {
  return (
    hasStoredConfig() &&
    !hasAccount(config) &&
    config.twitch.channels.length > 0
  )
}

/** True while login or at least one channel is still required. */
export function needsOnboardingForConfig(config: AppConfig): boolean {
  return !hasAccount(config) || config.twitch.channels.length === 0
}

export function loadConfig(): AppConfig {
  if (typeof window === "undefined") {
    return createDefaultConfig()
  }

  const raw = window.localStorage.getItem(PEEPOCHAT_STORAGE_KEY)
  if (raw === null) {
    return createDefaultConfig()
  }

  try {
    return parseConfig(JSON.parse(raw))
  } catch {
    // Fall back to the last known-good copy before wiping the session.
    const backupRaw = window.localStorage.getItem(PEEPOCHAT_BACKUP_STORAGE_KEY)
    if (backupRaw) {
      try {
        return parseConfig(JSON.parse(backupRaw))
      } catch {
        // Unrecoverable.
      }
    }

    return createDefaultConfig()
  }
}

export function saveConfig(config: AppConfig) {
  if (typeof window === "undefined") {
    return
  }

  const previousRaw = window.localStorage.getItem(PEEPOCHAT_STORAGE_KEY)
  if (previousRaw !== null) {
    window.localStorage.setItem(PEEPOCHAT_BACKUP_STORAGE_KEY, previousRaw)
  }

  const normalized = normalizeConfig({
    ...config,
    updatedAt: new Date().toISOString(),
  })
  window.localStorage.setItem(PEEPOCHAT_STORAGE_KEY, JSON.stringify(normalized))
}

export async function exportConfigBackup(config: AppConfig): Promise<string> {
  const normalized = normalizeConfig(config)
  const referencedSoundIds = [
    normalized.highlights.pingSoundCustomId,
    normalized.highlights.liveSoundCustomId,
  ].filter((id): id is string => typeof id === "string" && id.length > 0)

  const embeddedSounds =
    referencedSoundIds.length > 0
      ? await listEmbeddedCustomSounds(referencedSoundIds)
      : []
  const [ttsAssignments, ttsSoundEffects] = await Promise.all([
    getAllVoiceAssignments(),
    listSoundEffectAudioBackups(
      normalized.tts.soundEffects.map((sound) => sound.id)
    ),
  ])

  const envelope: BackupEnvelope = {
    app: "peepochat",
    appVersion: PEEPOCHAT_APP_VERSION,
    exportedAt: new Date().toISOString(),
    schemaVersion: PEEPOCHAT_SCHEMA_VERSION,
    data: sanitizeConfigForExport(normalized),
  }

  if (embeddedSounds.length > 0) {
    envelope.embeddedSounds = embeddedSounds
  }

  envelope.tts = {
    assignments: ttsAssignments,
    soundEffects: ttsSoundEffects,
  }

  return JSON.stringify(envelope, null, 2)
}

export type TtsBackupData = {
  assignments: TtsVoiceAssignment[] | null
  soundEffects: TtsSoundEffectAudioBackup[] | null
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

function parseTtsBackupData(
  input: { assignments?: unknown[]; soundEffects?: unknown[] } | undefined
): TtsBackupData {
  const assignments = input?.assignments?.flatMap((entry) => {
    if (!entry || typeof entry !== "object") {
      return []
    }
    const value = entry as Record<string, unknown>
    if (
      !isNonEmptyString(value.userName) ||
      !isNonEmptyString(value.voiceProfileId)
    ) {
      return []
    }
    const userName = normalizeLookupValue(value.userName)
    if (!userName) {
      return []
    }
    const now = new Date().toISOString()
    return [
      {
        userName,
        displayName: isNonEmptyString(value.displayName)
          ? value.displayName
          : value.userName,
        voiceProfileId: value.voiceProfileId,
        createdAt: isNonEmptyString(value.createdAt) ? value.createdAt : now,
        lastSeenAt: isNonEmptyString(value.lastSeenAt) ? value.lastSeenAt : now,
      } satisfies TtsVoiceAssignment,
    ]
  })

  const soundEffects = input?.soundEffects?.flatMap((entry) => {
    if (!entry || typeof entry !== "object") {
      return []
    }
    const value = entry as Record<string, unknown>
    if (
      !isNonEmptyString(value.id) ||
      !isNonEmptyString(value.mimeType) ||
      typeof value.data !== "string"
    ) {
      return []
    }
    return [
      {
        id: value.id,
        fileName: typeof value.fileName === "string" ? value.fileName : "",
        mimeType: value.mimeType,
        data: value.data,
      } satisfies TtsSoundEffectAudioBackup,
    ]
  })

  return {
    assignments: assignments ?? null,
    soundEffects: soundEffects ?? null,
  }
}

function assertPeepochatBackupSource(parsed: unknown) {
  if (!isRecord(parsed) || !("app" in parsed) || parsed.app === "peepochat") {
    return
  }
  if (parsed.app === "chatvoice") {
    throw new Error(
      "This is a Chatvoice backup. Import it from Settings > Data Management instead."
    )
  }
  throw new Error("This file isn't a Peepochat backup.")
}

export function parseBackupPayload(payload: string): {
  config: AppConfig
  embeddedSounds: BackupPreviewSound[]
  tts: TtsBackupData
  exportedAt: string | null
  appVersion: string | null
} {
  const parsed = JSON.parse(payload) as unknown
  assertPeepochatBackupSource(parsed)

  const envelopeResult = backupEnvelopeSchema.safeParse(parsed)
  if (envelopeResult.success) {
    return {
      config: parseConfig(envelopeResult.data.data),
      embeddedSounds:
        envelopeResult.data.embeddedSounds?.filter(
          (sound): sound is BackupPreviewSound =>
            Boolean(sound) &&
            typeof sound === "object" &&
            typeof (sound as BackupPreviewSound).id === "string" &&
            typeof (sound as BackupPreviewSound).name === "string" &&
            typeof (sound as BackupPreviewSound).mimeType === "string" &&
            typeof (sound as BackupPreviewSound).data === "string"
        ) ?? [],
      tts: parseTtsBackupData(envelopeResult.data.tts),
      exportedAt: envelopeResult.data.exportedAt,
      appVersion: envelopeResult.data.appVersion,
    }
  }

  return {
    config: parseConfig(parsed),
    embeddedSounds: [],
    tts: { assignments: null, soundEffects: null },
    exportedAt: null,
    appVersion: null,
  }
}

export function importConfigBackup(payload: string): AppConfig {
  return parseBackupPayload(payload).config
}

export type BackupPreviewSidebarItem =
  { type: "channel"; name: string } | { type: "split"; names: string[] }

export type BackupPreviewSound = {
  id: string
  name: string
  mimeType: string
  data: string
}

export type BackupPreview = {
  exportedAt: string | null
  appVersion: string | null
  accountDisplayName: string | null
  accountLogin: string | null
  channelCount: number
  sidebarItems: BackupPreviewSidebarItem[]
  pingRuleCount: number
  embeddedSounds: BackupPreviewSound[]
}

function buildBackupPreviewSidebarItems(
  config: AppConfig
): BackupPreviewSidebarItem[] {
  const channelNames = new Map(
    config.twitch.channels.map((channel) => [
      channel.login,
      channel.displayName?.trim() || channel.login,
    ])
  )
  const splits = new Map(config.layout.splits.map((split) => [split.id, split]))
  const items: BackupPreviewSidebarItem[] = []

  for (const key of normalizeSidebarOrder(config)) {
    if (key.startsWith(SPLIT_ORDER_PREFIX)) {
      const split = splits.get(key.slice(SPLIT_ORDER_PREFIX.length))
      if (!split) continue
      const names = normalizeSplitChannels(split.channels).map(
        (login) => channelNames.get(login) || login
      )
      if (names.length >= 2) {
        items.push({ type: "split", names })
      }
      continue
    }

    if (key.startsWith(CHANNEL_ORDER_PREFIX)) {
      const login = key.slice(CHANNEL_ORDER_PREFIX.length)
      const name = channelNames.get(login)
      if (name) {
        items.push({ type: "channel", name })
      }
    }
  }

  return items
}

export function parseBackupPreview(payload: string): BackupPreview {
  const { config, embeddedSounds, exportedAt, appVersion } =
    parseBackupPayload(payload)

  return {
    exportedAt,
    appVersion,
    accountDisplayName: config.twitch.account?.displayName ?? null,
    accountLogin: config.twitch.account?.login ?? null,
    channelCount: config.twitch.channels.length,
    sidebarItems: buildBackupPreviewSidebarItems(config),
    pingRuleCount: config.highlights.pings.length,
    embeddedSounds,
  }
}

/** Keep an active session when restoring a backup for the same Twitch account. */
export function mergeRestoredConfig(
  restoredConfig: AppConfig,
  existing: AppConfig,
  envClientId = ""
): AppConfig {
  const streaming = mergeRestoredStreamingConfig(
    restoredConfig.streaming,
    existing.streaming
  )
  const restored =
    streaming === restoredConfig.streaming
      ? restoredConfig
      : { ...restoredConfig, streaming }
  const restoredAccount = restored.twitch.account
  if (!restoredAccount) {
    return restored
  }

  const existingAccount = existing.twitch.account
  const sameAccount =
    existingAccount !== null && existingAccount.id === restoredAccount.id

  const restoredAccessToken = restoredAccount.accessToken.trim()
  const sessionAccount =
    !restoredAccessToken &&
    sameAccount &&
    existingAccount.accessToken.trim().length > 0
      ? existingAccount
      : null

  const accessToken = sessionAccount
    ? sessionAccount.accessToken
    : restoredAccessToken
  const clientId =
    sessionAccount?.clientId.trim() ||
    restoredAccount.clientId.trim() ||
    (sameAccount ? existingAccount.clientId : "") ||
    envClientId

  if (!accessToken) {
    return normalizeConfig({
      ...restored,
      twitch: {
        ...restored.twitch,
        account: null,
      },
    })
  }

  return normalizeConfig({
    ...restored,
    twitch: {
      ...restored.twitch,
      account: {
        ...restoredAccount,
        accessToken,
        clientId,
        scopes: sessionAccount ? sessionAccount.scopes : restoredAccount.scopes,
        accessTokenExpiresAt: sessionAccount
          ? sessionAccount.accessTokenExpiresAt
          : restoredAccount.accessTokenExpiresAt,
      },
    },
  })
}

const MAX_CONFIG_REPAIR_ATTEMPTS = 50

type ConfigSchemaIssue = { path: PropertyKey[] }

function parseConfig(input: unknown): AppConfig {
  const envelopeResult = backupEnvelopeSchema.safeParse(input)
  if (envelopeResult.success) {
    return parseConfig(envelopeResult.data.data)
  }

  if (!isRecord(input)) {
    throw new Error("Failed to parse saved config")
  }

  const coerced = {
    ...coerceConfigCredentials(input),
    highlights: migrateLegacyHighlights(input.highlights),
    layout: coerceLayoutShape(input.layout),
    schemaVersion: PEEPOCHAT_SCHEMA_VERSION,
  }

  const parsed = appConfigSchema.safeParse(coerced)
  if (parsed.success) {
    return normalizeConfig(parsed.data)
  }

  const repaired = repairConfig(coerced)
  if (!repaired) {
    throw new Error("Failed to parse saved config")
  }

  return normalizeConfig(repaired)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function migrateLegacyHighlights(input: unknown): unknown {
  if (!isRecord(input)) {
    return input
  }

  const migrated: Record<string, unknown> = {
    ...input,
    useDefaultSounds: resolveUseDefaultSounds(input),
  }

  if (
    typeof input.liveSoundCustomId !== "string" &&
    typeof input.notificationSoundCustomId === "string"
  ) {
    migrated.liveSoundCustomId = input.notificationSoundCustomId
  }

  return migrated
}

/**
 * Repair invalid values field-by-field (falling back to schema defaults)
 * instead of discarding the whole config.
 */
function repairConfig(input: unknown): AppConfig | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null
  }

  const defaults = createDefaultConfig() as unknown
  const repaired: Record<string, unknown> = {
    ...(input as Record<string, unknown>),
  }

  for (let attempt = 0; attempt < MAX_CONFIG_REPAIR_ATTEMPTS; attempt++) {
    const result = appConfigSchema.safeParse(repaired)
    if (result.success) {
      return result.data
    }

    const issue = result.error.issues[0]
    if (!applyConfigRepair(repaired, defaults, issue)) {
      return null
    }
  }

  return null
}

function applyConfigRepair(
  root: Record<string, unknown>,
  defaults: unknown,
  issue: ConfigSchemaIssue
): boolean {
  const path = issue.path

  const fallback = getAtPath(defaults, path)
  if (fallback !== undefined) {
    setAtPath(root, path, fallback)
    return true
  }

  // No default for this exact path; drop the offending array element.
  for (let i = path.length - 1; i >= 0; i--) {
    if (typeof path[i] !== "number") {
      continue
    }

    const array = getAtPath(root, path.slice(0, i))
    const index = path[i] as number
    if (Array.isArray(array) && index < array.length) {
      array.splice(index, 1)
      return true
    }

    return false
  }

  return false
}

function getAtPath(root: unknown, path: PropertyKey[]): unknown {
  if (path.length === 0) {
    return root
  }

  let current: unknown = root
  for (const key of path) {
    if (!current || typeof current !== "object") {
      return undefined
    }

    current = (current as Record<PropertyKey, unknown>)[key]
  }
  return current
}

function setAtPath(
  root: Record<string, unknown>,
  path: PropertyKey[],
  value: unknown
): void {
  let current: unknown = root
  for (let i = 0; i < path.length - 1; i++) {
    const next = (current as Record<PropertyKey, unknown>)[path[i]]
    if (!next || typeof next !== "object") {
      return
    }

    current = next
  }
  ;(current as Record<PropertyKey, unknown>)[path[path.length - 1]] = value
}

function coerceConfigCredentials(
  input: Record<string, unknown>
): Record<string, unknown> {
  const twitch = input.twitch
  if (!twitch || typeof twitch !== "object") {
    return input
  }

  const twitchRecord = twitch as Record<string, unknown>
  const account = twitchRecord.account
  if (!account || typeof account !== "object") {
    return input
  }

  const accountRecord = account as Record<string, unknown>
  return {
    ...input,
    twitch: {
      ...twitchRecord,
      account: {
        ...accountRecord,
        accessToken:
          typeof accountRecord.accessToken === "string"
            ? accountRecord.accessToken
            : "",
        clientId:
          typeof accountRecord.clientId === "string"
            ? accountRecord.clientId
            : "",
        scopes: Array.isArray(accountRecord.scopes)
          ? accountRecord.scopes.filter(
              (scope): scope is string => typeof scope === "string"
            )
          : [],
        accessTokenExpiresAt:
          typeof accountRecord.accessTokenExpiresAt === "number" &&
          Number.isFinite(accountRecord.accessTokenExpiresAt)
            ? accountRecord.accessTokenExpiresAt
            : undefined,
      },
    },
  }
}

const MESSAGE_URL_PATTERN = /https?:\/\/\S+/g

export type MessageUrlMatch = {
  url: string
  start: number
  end: number
}

export function findMessageUrls(text: string): MessageUrlMatch[] {
  return Array.from(text.matchAll(MESSAGE_URL_PATTERN), (match) => {
    const url = match[0]
    const start = match.index ?? 0

    return {
      url,
      start,
      end: start + url.length,
    }
  })
}

function resolveUseDefaultSounds(highlights: Record<string, unknown>): boolean {
  if (typeof highlights.useDefaultSounds === "boolean") {
    return highlights.useDefaultSounds
  }

  const pingSoundUseDefault = highlights.pingSoundUseDefault
  const liveSoundUseDefault = highlights.liveSoundUseDefault
  const notificationSoundUseDefault = highlights.notificationSoundUseDefault
  const pingSoundCustomId = highlights.pingSoundCustomId
  const liveSoundCustomId = highlights.liveSoundCustomId
  const notificationSoundCustomId = highlights.notificationSoundCustomId

  const usesCustomSounds =
    pingSoundUseDefault === false ||
    liveSoundUseDefault === false ||
    notificationSoundUseDefault === false ||
    (typeof pingSoundCustomId === "string" && pingSoundCustomId.trim()) ||
    (typeof liveSoundCustomId === "string" && liveSoundCustomId.trim()) ||
    (typeof notificationSoundCustomId === "string" &&
      notificationSoundCustomId.trim())

  return !usesCustomSounds
}

export function normalizeConfig(config: AppConfig): AppConfig {
  const twitch = {
    ...config.twitch,
    activeChannelLogin: config.twitch.activeChannelLogin
      .trim()
      .replace(/^#/, "")
      .toLowerCase(),
    channels: config.twitch.channels.map((channel) => ({
      ...channel,
      login: channel.login.trim().replace(/^#/, "").toLowerCase(),
      unreadIndicatorEnabled:
        channel.unreadIndicatorEnabled === true ||
        channel.unreadIndicatorEnabled === false
          ? channel.unreadIndicatorEnabled
          : null,
      liveNotificationsEnabled:
        channel.liveNotificationsEnabled === true ||
        channel.liveNotificationsEnabled === false
          ? channel.liveNotificationsEnabled
          : null,
    })),
    account: config.twitch.account
      ? {
          ...config.twitch.account,
          bannerImageUrl: config.twitch.account.bannerImageUrl ?? "",
          scopes: config.twitch.account.scopes ?? [],
        }
      : null,
  }

  if (
    twitch.activeChannelLogin &&
    !twitch.channels.some(
      (channel) => channel.login === twitch.activeChannelLogin
    )
  ) {
    twitch.channels = [
      ...twitch.channels,
      createTwitchChannel(twitch.activeChannelLogin),
    ]
  }

  const coerced = coerceLayoutShape(config.layout)
  const splits = coerced.splits.flatMap((split) => {
    const next = {
      id: split.id.trim(),
      channels: normalizeSplitChannels(split.channels),
      unreadIndicatorEnabled:
        split.unreadIndicatorEnabled === true ||
        split.unreadIndicatorEnabled === false
          ? split.unreadIndicatorEnabled
          : null,
      liveNotificationsEnabled:
        split.liveNotificationsEnabled === true ||
        split.liveNotificationsEnabled === false
          ? split.liveNotificationsEnabled
          : null,
      layout: normalizeSplitLayout(split.layout, split.channels),
    }
    return next.id && next.channels.length >= 2 ? [next] : []
  })

  let activeSplitId = coerced.activeSplitId
  if (activeSplitId && !splits.some((split) => split.id === activeSplitId)) {
    activeSplitId = null
  }

  const layoutBase = {
    activeSplitId,
    splits,
    sidebarOrder: coerced.sidebarOrder ?? [],
  }

  const normalizedLayout = normalizeSidebarOrder({
    ...config,
    twitch,
    layout: layoutBase,
  })

  const chat = {
    ...config.chat,
    fontFamily: migrateChatFontFamilyInput(config.chat.fontFamily),
    streamInfo: {
      ...createDefaultConfig().chat.streamInfo,
      ...config.chat.streamInfo,
    },
  }

  if (chat.linkEmoteScaleToFontSize) {
    chat.emoteScale = chat.fontSizePx
  }

  const seenNicknameLogins = new Set<string>()
  const seenNicknames = new Set<string>()
  const nicknames = {
    entries: (config.nicknames?.entries ?? []).flatMap((entry) => {
      const login = entry.login.trim().toLowerCase()
      const nickname = entry.nickname.trim()
      if (!login || !nickname || seenNicknameLogins.has(login)) {
        return []
      }
      if (seenNicknames.has(nickname.toLowerCase())) {
        return []
      }

      seenNicknameLogins.add(login)
      seenNicknames.add(nickname.toLowerCase())
      return [{ login, nickname }]
    }),
  }

  const highlights = {
    ...createDefaultConfig().highlights,
    ...config.highlights,
    pingOnUsernameMention: config.highlights?.pingOnUsernameMention ?? true,
    highlightPingedMessages: config.highlights?.highlightPingedMessages ?? true,
    useDefaultSounds: config.highlights?.useDefaultSounds ?? true,
    pingSoundCustomId:
      typeof config.highlights?.pingSoundCustomId === "string"
        ? config.highlights.pingSoundCustomId.trim() || null
        : null,
    liveSoundCustomId:
      typeof config.highlights?.liveSoundCustomId === "string"
        ? config.highlights.liveSoundCustomId.trim() || null
        : null,
    pings: (config.highlights?.pings ?? []).map((rule) => ({
      id: rule.id.trim(),
      pattern: rule.pattern,
      enabled: rule.enabled ?? true,
      notify: rule.notify ?? true,
    })),
  }

  return {
    ...config,
    updatedAt: config.updatedAt || new Date().toISOString(),
    schemaVersion: PEEPOCHAT_SCHEMA_VERSION,
    twitch,
    chat,
    highlights,
    nicknames,
    tts: normalizeTtsConfig(config.tts),
    streaming: normalizeStreamingConfig(config.streaming),
    layout: {
      activeSplitId,
      splits,
      sidebarOrder: normalizedLayout,
    },
  }
}

function sanitizeConfigForExport(config: AppConfig): AppConfigBackup {
  const streaming = sanitizeStreamingConfigForExport(config.streaming)
  const account = config.twitch.account
  if (!account) {
    return { ...config, streaming }
  }

  const {
    accessToken: _accessToken,
    clientId: _clientId,
    accessTokenExpiresAt: _accessTokenExpiresAt,
    ...accountExport
  } = account

  return {
    ...config,
    streaming,
    twitch: {
      ...config.twitch,
      account: accountExport,
    },
  }
}
