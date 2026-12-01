import { z } from "zod"

import { migrateChatFontFamilyInput } from "@/lib/chat/presentation/fonts"
import {
  isValidObsHost,
  isValidObsPort,
  normalizeObsHost,
  OBS_DEFAULT_HOST,
  OBS_DEFAULT_PORT,
} from "@/lib/obs/obs-endpoint"
import { normalizeChannelLogin } from "@/lib/twitch/channel/channel"

export const OVERLAY_FONT_SIZE_MIN = 12
export const OVERLAY_FONT_SIZE_MAX = 48
export const OVERLAY_FONT_SIZE_DEFAULT = 20
export const OVERLAY_BACKGROUND_OPACITY_MIN = 0
export const OVERLAY_BACKGROUND_OPACITY_MAX = 100
export const OVERLAY_BACKGROUND_OPACITY_DEFAULT = 0
export const OVERLAY_TOP_FADE_MIN = 0
export const OVERLAY_TOP_FADE_MAX = 100
export const OVERLAY_TOP_FADE_DEFAULT = 0
export const OVERLAY_MAX_MESSAGES_MIN = 1
export const OVERLAY_MAX_MESSAGES_MAX = 50
export const OVERLAY_MAX_MESSAGES_DEFAULT = 20
export const OVERLAY_MESSAGE_DURATION_MIN = 0
export const OVERLAY_MESSAGE_DURATION_MAX = 120
export const OVERLAY_MESSAGE_DURATION_DEFAULT = 0

const overlayTextStyleSchema = z.enum(["plain", "shadow", "outline"])

const overlayAppearanceShape = {
  fontFamily: z.string().max(200).catch(""),
  fontSizePx: z
    .number()
    .int()
    .min(OVERLAY_FONT_SIZE_MIN)
    .max(OVERLAY_FONT_SIZE_MAX)
    .catch(OVERLAY_FONT_SIZE_DEFAULT),
  textStyle: overlayTextStyleSchema.catch("shadow"),
  backgroundOpacity: z
    .number()
    .int()
    .min(OVERLAY_BACKGROUND_OPACITY_MIN)
    .max(OVERLAY_BACKGROUND_OPACITY_MAX)
    .catch(OVERLAY_BACKGROUND_OPACITY_DEFAULT),
  topFadePercent: z
    .number()
    .int()
    .min(OVERLAY_TOP_FADE_MIN)
    .max(OVERLAY_TOP_FADE_MAX)
    .catch(OVERLAY_TOP_FADE_DEFAULT),
  maxMessages: z
    .number()
    .int()
    .min(OVERLAY_MAX_MESSAGES_MIN)
    .max(OVERLAY_MAX_MESSAGES_MAX)
    .catch(OVERLAY_MAX_MESSAGES_DEFAULT),
  messageDurationSeconds: z
    .number()
    .int()
    .min(OVERLAY_MESSAGE_DURATION_MIN)
    .max(OVERLAY_MESSAGE_DURATION_MAX)
    .catch(OVERLAY_MESSAGE_DURATION_DEFAULT),
  animationsEnabled: z.boolean().catch(true),
  badgesEnabled: z.boolean().catch(true),
  repliesEnabled: z.boolean().catch(false),
  gifsEnabled: z.boolean().catch(true),
}

export const chatOverlayAppearanceSchema = z.object(overlayAppearanceShape)

const chatOverlaySchema = z.object({
  ...overlayAppearanceShape,
  channelLogin: z.string().catch(""),
  hideCommands: z.boolean().catch(false),
  hiddenUsers: z.array(z.string()).catch([]),
})

const obsSchema = z.object({
  enabled: z.boolean().catch(false),
  host: z.string().refine(isValidObsHost).catch(OBS_DEFAULT_HOST),
  port: z.number().refine(isValidObsPort).catch(OBS_DEFAULT_PORT),
  password: z.string().catch(""),
  doNotDisturbWhileConnected: z.boolean().catch(true),
})

export type OverlayTextStyle = z.infer<typeof overlayTextStyleSchema>
export type ChatOverlayAppearance = z.infer<typeof chatOverlayAppearanceSchema>
export type ChatOverlayConfig = z.infer<typeof chatOverlaySchema>
export type ObsConfig = z.infer<typeof obsSchema>
export type StreamingConfig = {
  obs: ObsConfig
  chatOverlay: ChatOverlayConfig
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function normalizeOverlayUserList(values: string[]): string[] {
  return [
    ...new Set(
      values.map((value) => value.trim().replace(/^@/, "").toLowerCase())
    ),
  ].filter(Boolean)
}

export function normalizeStreamingConfig(input: unknown): StreamingConfig {
  const record = asRecord(input)
  const obs = obsSchema.parse(asRecord(record.obs))
  const chatOverlay = chatOverlaySchema.parse(asRecord(record.chatOverlay))

  return {
    obs: { ...obs, host: normalizeObsHost(obs.host) },
    chatOverlay: {
      ...chatOverlay,
      fontFamily: migrateChatFontFamilyInput(chatOverlay.fontFamily),
      channelLogin: normalizeChannelLogin(chatOverlay.channelLogin),
      hiddenUsers: normalizeOverlayUserList(chatOverlay.hiddenUsers),
    },
  }
}

export function createDefaultStreamingConfig(): StreamingConfig {
  return normalizeStreamingConfig(undefined)
}

export function getChatOverlayAppearance(
  config: ChatOverlayConfig
): ChatOverlayAppearance {
  return chatOverlayAppearanceSchema.parse(config)
}

export function resolveChatOverlayChannel(
  config: ChatOverlayConfig,
  accountLogin: string | null | undefined
): string {
  return config.channelLogin || normalizeChannelLogin(accountLogin ?? "")
}

export function sanitizeStreamingConfigForExport(
  config: StreamingConfig
): StreamingConfig {
  return { ...config, obs: { ...config.obs, password: "" } }
}

export function mergeRestoredStreamingConfig(
  restored: StreamingConfig,
  existing: StreamingConfig
): StreamingConfig {
  if (
    restored.obs.password ||
    !existing.obs.password ||
    restored.obs.host !== existing.obs.host ||
    restored.obs.port !== existing.obs.port
  ) {
    return restored
  }

  return {
    ...restored,
    obs: { ...restored.obs, password: existing.obs.password },
  }
}
