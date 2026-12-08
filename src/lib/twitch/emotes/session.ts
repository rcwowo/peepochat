import {
  fetchAllUserChatEmotes,
  fetchChannelChatEmotes,
  fetchGlobalChatEmotes,
  type TwitchChatEmote,
} from "@/lib/twitch/auth/api"

export type TwitchEmoteSessionAuth = {
  accessToken: string
  clientId: string
  userId: string
}

export const TWITCH_EMOTE_NEGATIVE_TTL_MS = 30_000

type EmoteCacheEntry =
  | { status: "ok"; emotes: TwitchChatEmote[] }
  | { status: "failed"; failedAt: number }

type EmoteLoadOutcome = {
  ok: boolean
  emotes: TwitchChatEmote[]
}

type SessionSharedEmotes = {
  global: TwitchChatEmote[]
  userAll: TwitchChatEmote[]
  complete: boolean
}

type SessionChannelEmotes = {
  channel: TwitchChatEmote[]
  complete: boolean
}

let sessionKey: string | null = null
let globalCache: EmoteCacheEntry | null = null
let userAllCache: EmoteCacheEntry | null = null
let globalInflight: Promise<EmoteLoadOutcome> | null = null
let userAllInflight: Promise<EmoteLoadOutcome> | null = null
const channelCache = new Map<string, EmoteCacheEntry>()
const channelInflight = new Map<string, Promise<EmoteLoadOutcome>>()

function authKey(auth: TwitchEmoteSessionAuth) {
  return `${auth.clientId}:${auth.userId}`
}

function canUseSession(
  auth: TwitchEmoteSessionAuth | null | undefined
): auth is TwitchEmoteSessionAuth {
  return Boolean(
    auth?.accessToken?.trim() && auth?.clientId?.trim() && auth?.userId?.trim()
  )
}

function ensureSessionKey(key: string) {
  if (sessionKey === key) {
    return
  }

  clearTwitchEmoteSessionCache()
  sessionKey = key
}

function isActiveFailure(entry: EmoteCacheEntry | null | undefined): boolean {
  return (
    entry !== null &&
    entry !== undefined &&
    entry.status === "failed" &&
    Date.now() - entry.failedAt < TWITCH_EMOTE_NEGATIVE_TTL_MS
  )
}

export function clearTwitchEmoteSessionCache() {
  sessionKey = null
  globalCache = null
  userAllCache = null
  globalInflight = null
  userAllInflight = null
  channelCache.clear()
  channelInflight.clear()
}

function clearChannelInflightForRoom(roomId: string) {
  const suffix = `:${roomId}`
  for (const key of channelInflight.keys()) {
    if (key.endsWith(suffix)) {
      channelInflight.delete(key)
    }
  }
}

export function clearChannelTwitchEmoteCache(roomId?: string) {
  if (roomId) {
    channelCache.delete(roomId)
    clearChannelInflightForRoom(roomId)
    return
  }

  channelCache.clear()
  channelInflight.clear()
}

function loadGlobalEmotes(
  auth: TwitchEmoteSessionAuth,
  key: string
): Promise<EmoteLoadOutcome> {
  if (globalCache?.status === "ok") {
    return Promise.resolve({ ok: true, emotes: globalCache.emotes })
  }
  if (isActiveFailure(globalCache)) {
    return Promise.resolve({ ok: false, emotes: [] })
  }
  if (globalInflight) {
    return globalInflight
  }

  const request = fetchGlobalChatEmotes(auth.accessToken, auth.clientId)
    .then((emotes): EmoteLoadOutcome => {
      if (sessionKey === key) {
        globalCache = { status: "ok", emotes }
      }
      return { ok: true, emotes }
    })
    .catch((): EmoteLoadOutcome => {
      if (sessionKey === key && globalCache?.status !== "ok") {
        globalCache = { status: "failed", failedAt: Date.now() }
      }
      return { ok: false, emotes: [] }
    })
    .finally(() => {
      if (globalInflight === request) {
        globalInflight = null
      }
    })

  globalInflight = request
  return request
}

function loadUserAllEmotes(
  auth: TwitchEmoteSessionAuth,
  key: string
): Promise<EmoteLoadOutcome> {
  if (userAllCache?.status === "ok") {
    return Promise.resolve({ ok: true, emotes: userAllCache.emotes })
  }
  if (isActiveFailure(userAllCache)) {
    return Promise.resolve({ ok: false, emotes: [] })
  }
  if (userAllInflight) {
    return userAllInflight
  }

  const request = fetchAllUserChatEmotes(
    auth.userId,
    auth.accessToken,
    auth.clientId
  )
    .then((emotes): EmoteLoadOutcome => {
      if (sessionKey === key) {
        userAllCache = { status: "ok", emotes }
      }
      return { ok: true, emotes }
    })
    .catch((): EmoteLoadOutcome => {
      if (sessionKey === key && userAllCache?.status !== "ok") {
        userAllCache = { status: "failed", failedAt: Date.now() }
      }
      return { ok: false, emotes: [] }
    })
    .finally(() => {
      if (userAllInflight === request) {
        userAllInflight = null
      }
    })

  userAllInflight = request
  return request
}

export async function loadSharedTwitchEmotes(
  auth: TwitchEmoteSessionAuth
): Promise<SessionSharedEmotes> {
  const key = authKey(auth)
  ensureSessionKey(key)

  const [globalResult, userAllResult] = await Promise.all([
    loadGlobalEmotes(auth, key),
    loadUserAllEmotes(auth, key),
  ])

  return {
    global: globalResult.emotes,
    userAll: userAllResult.emotes,
    complete: globalResult.ok && userAllResult.ok,
  }
}

async function loadChannelTwitchEmotes(
  auth: TwitchEmoteSessionAuth,
  roomId: string
): Promise<SessionChannelEmotes> {
  const key = authKey(auth)
  ensureSessionKey(key)

  const cached = channelCache.get(roomId)
  if (cached?.status === "ok") {
    return { channel: cached.emotes, complete: true }
  }
  if (isActiveFailure(cached)) {
    return { channel: [], complete: false }
  }

  const inflightKey = `channel:${key}:${roomId}`
  const pending = channelInflight.get(inflightKey)
  if (pending) {
    const outcome = await pending
    return { channel: outcome.emotes, complete: outcome.ok }
  }

  const request = fetchChannelChatEmotes(
    roomId,
    auth.accessToken,
    auth.clientId
  )
    .then((emotes): EmoteLoadOutcome => {
      if (sessionKey === key) {
        channelCache.set(roomId, { status: "ok", emotes })
      }
      return { ok: true, emotes }
    })
    .catch((): EmoteLoadOutcome => {
      if (sessionKey === key && channelCache.get(roomId)?.status !== "ok") {
        channelCache.set(roomId, { status: "failed", failedAt: Date.now() })
      }
      return { ok: false, emotes: [] }
    })
    .finally(() => {
      if (channelInflight.get(inflightKey) === request) {
        channelInflight.delete(inflightKey)
      }
    })

  channelInflight.set(inflightKey, request)
  const outcome = await request
  return { channel: outcome.emotes, complete: outcome.ok }
}

export async function loadTwitchEmotesForComposer(options: {
  roomId: string
  accessToken?: string
  clientId?: string
  userId?: string
}): Promise<{
  global: TwitchChatEmote[]
  userAll: TwitchChatEmote[]
  channel: TwitchChatEmote[]
  userChannel: TwitchChatEmote[]
  complete: boolean
}> {
  const auth: TwitchEmoteSessionAuth | null = canUseSession({
    accessToken: options.accessToken ?? "",
    clientId: options.clientId ?? "",
    userId: options.userId ?? "",
  })
    ? {
        accessToken: options.accessToken!.trim(),
        clientId: options.clientId!.trim(),
        userId: options.userId!.trim(),
      }
    : null

  if (!auth) {
    return {
      global: [],
      userAll: [],
      channel: [],
      userChannel: [],
      complete: true,
    }
  }

  const [shared, channel] = await Promise.all([
    loadSharedTwitchEmotes(auth),
    loadChannelTwitchEmotes(auth, options.roomId),
  ])

  return {
    global: shared.global,
    userAll: shared.userAll,
    channel: channel.channel,
    userChannel: shared.userAll,
    complete: shared.complete && channel.complete,
  }
}
