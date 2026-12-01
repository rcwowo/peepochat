import { z } from "zod"

import { chatOverlayAppearanceSchema } from "@/lib/streaming/streaming-config"

export const PROTOCOL_ORIGIN = "peepochat"
export const PROTOCOL_VERSION = 1

const MAX_ID_LENGTH = 200
const MAX_NAME_LENGTH = 200
const MAX_TEXT_LENGTH = 4000
const MAX_URL_LENGTH = 2048
const MAX_SEGMENTS = 1000
const MAX_MESSAGES = 200

const idSchema = z.string().min(1).max(MAX_ID_LENGTH)
const nameSchema = z.string().max(MAX_NAME_LENGTH)
const textSchema = z.string().max(MAX_TEXT_LENGTH)
const urlSchema = z.string().max(MAX_URL_LENGTH)
const offsetSchema = z.number().int().min(0)

const emoteBaseSchema = z.object({
  id: nameSchema,
  code: textSchema,
  provider: z.enum(["twitch", "bttv", "ffz", "7tv"]),
  imageUrl: urlSchema,
  start: offsetSchema,
  end: offsetSchema,
})

const emoteSchema = emoteBaseSchema.extend({
  cheermote: z
    .object({ prefix: nameSchema, amount: z.number(), color: nameSchema })
    .optional(),
  overlays: z.array(emoteBaseSchema).max(MAX_SEGMENTS).optional(),
})

const gifSchema = z.object({
  id: nameSchema,
  url: urlSchema,
  start: offsetSchema,
  end: offsetSchema,
})

const badgeSchema = z.object({
  id: nameSchema,
  title: nameSchema,
  imageUrl: urlSchema,
})

const overlayMessageSchema = z.object({
  id: idSchema,
  userId: z.string().max(MAX_ID_LENGTH).nullable(),
  userName: nameSchema,
  displayName: nameSchema,
  color: nameSchema.nullable(),
  text: textSchema,
  isAction: z.boolean(),
  emotes: z.array(emoteSchema).max(MAX_SEGMENTS),
  gifs: z.array(gifSchema).max(MAX_SEGMENTS),
  badges: z.array(badgeSchema).max(MAX_SEGMENTS),
  sourceChannel: z
    .object({
      login: nameSchema,
      displayName: nameSchema,
      profileImageUrl: urlSchema,
    })
    .nullable(),
  reply: z
    .object({
      displayName: nameSchema,
      color: nameSchema.nullable(),
      text: textSchema,
    })
    .nullable(),
})

const overlayRemovalSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("messages"),
    messageIds: z.array(idSchema).max(MAX_SEGMENTS),
  }),
  z.object({
    kind: z.literal("user"),
    userId: z.string().max(MAX_ID_LENGTH).nullable(),
    userName: nameSchema.nullable(),
  }),
  z.object({ kind: z.literal("all") }),
])

const timedMessageSchema = z.object({
  message: overlayMessageSchema,
  ageMs: z.number().min(0),
})

const protocolMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat-overlay.hello"), data: z.object({}) }),
  z.object({
    type: z.literal("chat-overlay.ping"),
    data: z.object({ hostId: idSchema }),
  }),
  z.object({
    type: z.literal("chat-overlay.pong"),
    data: z.object({ overlayId: idSchema }),
  }),
  z.object({
    type: z.literal("chat-overlay.snapshot"),
    data: z.object({
      overlayId: idSchema.nullable(),
      appearance: chatOverlayAppearanceSchema,
      messages: z.array(timedMessageSchema).max(MAX_MESSAGES),
    }),
  }),
  z.object({
    type: z.literal("chat-overlay.appearance"),
    data: z.object({ appearance: chatOverlayAppearanceSchema }),
  }),
  z.object({
    type: z.literal("chat-overlay.message"),
    data: z.object({ message: overlayMessageSchema }),
  }),
  z.object({
    type: z.literal("chat-overlay.remove"),
    data: overlayRemovalSchema,
  }),
])

const envelopeHeaderSchema = z.object({
  origin: z.literal(PROTOCOL_ORIGIN),
  version: z.literal(PROTOCOL_VERSION),
  sender: idSchema,
})

export type OverlayEmote = z.infer<typeof emoteSchema>
export type OverlayBadge = z.infer<typeof badgeSchema>
export type OverlayMessage = z.infer<typeof overlayMessageSchema>
export type OverlayRemoval = z.infer<typeof overlayRemovalSchema>
export type TimedOverlayMessage = z.infer<typeof timedMessageSchema>
export type ProtocolMessage = z.infer<typeof protocolMessageSchema>
export type ProtocolEnvelope = ProtocolMessage & { sender: string }

export function createEnvelope(
  sender: string,
  message: ProtocolMessage
): Record<string, unknown> {
  return {
    origin: PROTOCOL_ORIGIN,
    version: PROTOCOL_VERSION,
    sender,
    type: message.type,
    data: message.data,
  }
}

export function parseEnvelope(input: unknown): ProtocolEnvelope | null {
  const header = envelopeHeaderSchema.safeParse(input)
  if (!header.success) {
    return null
  }

  const message = protocolMessageSchema.safeParse(input)
  if (!message.success) {
    return null
  }

  return { ...message.data, sender: header.data.sender }
}
