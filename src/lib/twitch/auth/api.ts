import { devLoggedFetch } from "@/lib/dev-logger"
import {
  createRequestSignal,
  DEFAULT_REQUEST_TIMEOUT_MS,
  helixFetch,
  parseRetryAfterMs,
} from "@/lib/twitch/auth/helix-fetch"

export type TwitchValidatedToken = {
  clientId: string
  login: string
  userId: string
  expiresIn: number
  scopes: string[]
}

export type TwitchUser = {
  id: string
  login: string
  displayName: string
  profileImageUrl: string
  bannerImageUrl: string
  description: string
  createdAt: string
  broadcasterType: string
  type: string
}

export type TwitchModeratorStatus = {
  userId: string
  userLogin: string
  userName: string
}

export type TwitchVipStatus = {
  userId: string
  userLogin: string
  userName: string
}

export type TwitchBlockedUser = {
  userId: string
  userLogin: string
  userName: string
}

export class TwitchApiError extends Error {
  status: number
  retryAfterMs: number | null

  constructor(
    message: string,
    status: number,
    retryAfterMs: number | null = null
  ) {
    super(message)
    this.name = "TwitchApiError"
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

export async function validateTwitchToken(
  accessToken: string,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<TwitchValidatedToken> {
  const response = await helixFetch("https://id.twitch.tv/oauth2/validate", {
    headers: {
      Authorization: `OAuth ${accessToken}`,
    },
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
    notifyAuthInvalidation: false,
    label: "twitch:validate",
  })

  if (!response.ok) {
    if (response.status === 401) {
      throw new TwitchApiError("Twitch token is invalid or expired.", 401)
    }

    throw new TwitchApiError(
      `Twitch token validation failed (${response.status}).`,
      response.status,
      parseRetryAfterMs(response)
    )
  }

  const payload = (await response.json()) as {
    client_id: string
    login: string
    user_id: string
    expires_in: number
    scopes?: string[]
  }

  return {
    clientId: payload.client_id,
    login: payload.login,
    userId: payload.user_id,
    expiresIn: payload.expires_in,
    scopes: payload.scopes ?? [],
  }
}

export async function revokeTwitchToken(
  accessToken: string,
  clientId: string
): Promise<boolean> {
  try {
    const response = await devLoggedFetch(
      "https://id.twitch.tv/oauth2/revoke",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          client_id: clientId,
          token: accessToken,
        }),
        signal: createRequestSignal(DEFAULT_REQUEST_TIMEOUT_MS),
      }
    )

    return response.ok
  } catch {
    return false
  }
}

export async function fetchTwitchUser(
  accessToken: string,
  clientId: string
): Promise<TwitchUser> {
  const response = await helixFetch("https://api.twitch.tv/helix/users", {
    headers: helixHeaders(accessToken, clientId),
  })

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not load Twitch user profile.",
      response.status,
      parseRetryAfterMs(response)
    )
  }

  const payload = (await response.json()) as {
    data?: TwitchUserPayload[]
  }

  const user = payload.data?.[0]
  if (!user) {
    throw new TwitchApiError("Twitch user profile was not found.", 404)
  }

  return parseTwitchUser(user)
}

export async function fetchTwitchUsersById(
  ids: string[],
  accessToken: string,
  clientId: string
): Promise<TwitchUser[]> {
  const normalized = [
    ...new Set(
      ids.flatMap((id) => {
        const trimmed = id.trim()
        return trimmed ? [trimmed] : []
      })
    ),
  ]

  if (normalized.length === 0) {
    return []
  }

  const chunks: string[][] = []
  for (let index = 0; index < normalized.length; index += 100) {
    chunks.push(normalized.slice(index, index + 100))
  }

  const chunkResults = await Promise.all(
    chunks.map(async (chunk) => {
      const params = new URLSearchParams()
      for (const id of chunk) {
        params.append("id", id)
      }

      const response = await helixFetch(
        `https://api.twitch.tv/helix/users?${params.toString()}`,
        { headers: helixHeaders(accessToken, clientId) }
      )

      if (!response.ok) {
        throw new TwitchApiError(
          "Could not load Twitch users.",
          response.status,
          parseRetryAfterMs(response)
        )
      }

      const payload = (await response.json()) as { data?: TwitchUserPayload[] }

      return (payload.data ?? []).map(parseTwitchUser)
    })
  )

  return chunkResults.flat()
}

export async function fetchTwitchUsersByLogin(
  logins: string[],
  accessToken: string,
  clientId: string,
  options?: { signal?: AbortSignal }
): Promise<TwitchUser[]> {
  const normalized = [
    ...new Set(
      logins.flatMap((login) => {
        const value = login.trim().replace(/^#/, "").toLowerCase()
        return value ? [value] : []
      })
    ),
  ]

  if (normalized.length === 0) {
    return []
  }

  const chunks: string[][] = []
  for (let index = 0; index < normalized.length; index += 100) {
    chunks.push(normalized.slice(index, index + 100))
  }

  const chunkResults = await Promise.all(
    chunks.map(async (chunk) => {
      const params = new URLSearchParams()
      for (const login of chunk) {
        params.append("login", login)
      }

      const response = await helixFetch(
        `https://api.twitch.tv/helix/users?${params.toString()}`,
        {
          headers: helixHeaders(accessToken, clientId),
          signal: options?.signal,
        }
      )

      if (!response.ok) {
        throw new TwitchApiError(
          "Could not load Twitch channels.",
          response.status,
          parseRetryAfterMs(response)
        )
      }

      const payload = (await response.json()) as { data?: TwitchUserPayload[] }

      return (payload.data ?? []).map(parseTwitchUser)
    })
  )

  return chunkResults.flat()
}

type TwitchUserPayload = {
  id: string
  login: string
  display_name: string
  profile_image_url?: string
  offline_image_url?: string
  description?: string
  created_at?: string
  broadcaster_type?: string
  type?: string
}

function parseTwitchUser(user: TwitchUserPayload): TwitchUser {
  return {
    id: user.id,
    login: user.login,
    displayName: user.display_name,
    profileImageUrl: user.profile_image_url ?? "",
    bannerImageUrl: "",
    description: user.description ?? "",
    createdAt: user.created_at ?? "",
    broadcasterType: user.broadcaster_type ?? "",
    type: user.type ?? "",
  }
}

export type TwitchChatBadgeVersion = {
  id: string
  title: string
  description: string
  imageUrl: string
  imageUrl2x: string
  imageUrl4x: string
}

export type TwitchChatBadgeSet = {
  setId: string
  versions: TwitchChatBadgeVersion[]
}

export async function fetchGlobalChatBadges(
  accessToken: string,
  clientId: string
): Promise<TwitchChatBadgeSet[]> {
  const response = await helixFetch(
    "https://api.twitch.tv/helix/chat/badges/global",
    {
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not load global chat badges.",
      response.status,
      parseRetryAfterMs(response)
    )
  }

  const payload = (await response.json()) as {
    data?: Array<{
      set_id: string
      versions?: Array<{
        id: string
        title: string
        description: string
        image_url_1x: string
        image_url_2x: string
        image_url_4x: string
      }>
    }>
  }

  return parseChatBadgeSets(payload.data)
}

export async function fetchChannelChatBadges(
  broadcasterId: string,
  accessToken: string,
  clientId: string
): Promise<TwitchChatBadgeSet[]> {
  const params = new URLSearchParams({ broadcaster_id: broadcasterId })
  const response = await helixFetch(
    `https://api.twitch.tv/helix/chat/badges?${params.toString()}`,
    {
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not load channel chat badges.",
      response.status,
      parseRetryAfterMs(response)
    )
  }

  const payload = (await response.json()) as {
    data?: Array<{
      set_id: string
      versions?: Array<{
        id: string
        title: string
        description: string
        image_url_1x: string
        image_url_2x: string
        image_url_4x: string
      }>
    }>
  }

  return parseChatBadgeSets(payload.data)
}

export type TwitchSharedChatSession = {
  sessionId: string
  hostBroadcasterId: string
  participants: Array<{ broadcasterId: string }>
  createdAt: string
  updatedAt: string
}

export async function fetchSharedChatSession(
  broadcasterId: string,
  accessToken: string,
  clientId: string
): Promise<TwitchSharedChatSession | null> {
  const id = broadcasterId.trim()
  if (!id) {
    return null
  }

  const params = new URLSearchParams({ broadcaster_id: id })
  const response = await helixFetch(
    `https://api.twitch.tv/helix/shared_chat/session?${params.toString()}`,
    { headers: helixHeaders(accessToken, clientId) }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not load shared chat session.",
      response.status,
      parseRetryAfterMs(response)
    )
  }

  const payload = (await response.json()) as {
    data?: Array<{
      session_id?: string
      host_broadcaster_id?: string
      participants?: Array<{ broadcaster_id?: string }>
      created_at?: string
      updated_at?: string
    }>
  }

  const session = payload.data?.[0]
  const sessionId = session?.session_id?.trim() ?? ""
  if (!session || !sessionId) {
    return null
  }

  const participants = (session.participants ?? []).flatMap((participant) => {
    const participantId = participant.broadcaster_id?.trim() ?? ""
    return participantId ? [{ broadcasterId: participantId }] : []
  })

  return {
    sessionId,
    hostBroadcasterId: session.host_broadcaster_id?.trim() || id,
    participants,
    createdAt: session.created_at ?? "",
    updatedAt: session.updated_at ?? "",
  }
}

export async function fetchTwitchModeratorStatus({
  broadcasterId,
  userId,
  accessToken,
  clientId,
}: {
  broadcasterId: string
  userId: string
  accessToken: string
  clientId: string
}): Promise<TwitchModeratorStatus | null> {
  const params = new URLSearchParams({ broadcaster_id: broadcasterId })
  params.append("user_id", userId)

  const response = await helixFetch(
    `https://api.twitch.tv/helix/moderation/moderators?${params.toString()}`,
    { headers: helixHeaders(accessToken, clientId) }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not load moderator status.",
      response.status,
      parseRetryAfterMs(response)
    )
  }

  const payload = (await response.json()) as {
    data?: Array<{
      user_id: string
      user_login: string
      user_name: string
    }>
  }

  const entry = payload.data?.[0]
  if (!entry) {
    return null
  }

  return {
    userId: entry.user_id,
    userLogin: entry.user_login,
    userName: entry.user_name,
  }
}

export async function fetchTwitchVipStatus({
  broadcasterId,
  userId,
  accessToken,
  clientId,
}: {
  broadcasterId: string
  userId: string
  accessToken: string
  clientId: string
}): Promise<TwitchVipStatus | null> {
  const params = new URLSearchParams({ broadcaster_id: broadcasterId })
  params.append("user_id", userId)

  const response = await helixFetch(
    `https://api.twitch.tv/helix/channels/vips?${params.toString()}`,
    { headers: helixHeaders(accessToken, clientId) }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not load VIP status.",
      response.status,
      parseRetryAfterMs(response)
    )
  }

  const payload = (await response.json()) as {
    data?: Array<{
      user_id: string
      user_login: string
      user_name: string
    }>
  }

  const entry = payload.data?.[0]
  if (!entry) {
    return null
  }

  return {
    userId: entry.user_id,
    userLogin: entry.user_login,
    userName: entry.user_name,
  }
}

export async function banTwitchUser({
  broadcasterId,
  moderatorId,
  userId,
  accessToken,
  clientId,
  reason,
  durationSeconds,
}: {
  broadcasterId: string
  moderatorId: string
  userId: string
  accessToken: string
  clientId: string
  reason?: string
  durationSeconds?: number
}): Promise<void> {
  const params = new URLSearchParams({
    broadcaster_id: broadcasterId,
    moderator_id: moderatorId,
  })
  const body: {
    data: { user_id: string; reason?: string; duration?: number }
  } = {
    data: { user_id: userId },
  }

  if (reason?.trim()) {
    body.data.reason = reason.trim()
  }
  if (durationSeconds && durationSeconds > 0) {
    body.data.duration = Math.floor(durationSeconds)
  }

  const response = await helixFetch(
    `https://api.twitch.tv/helix/moderation/bans?${params.toString()}`,
    {
      method: "POST",
      headers: helixJsonHeaders(accessToken, clientId),
      body: JSON.stringify(body),
    }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not update ban status.",
      response.status,
      parseRetryAfterMs(response)
    )
  }
}

export async function unbanTwitchUser({
  broadcasterId,
  moderatorId,
  userId,
  accessToken,
  clientId,
}: {
  broadcasterId: string
  moderatorId: string
  userId: string
  accessToken: string
  clientId: string
}): Promise<void> {
  const params = new URLSearchParams({
    broadcaster_id: broadcasterId,
    moderator_id: moderatorId,
    user_id: userId,
  })

  const response = await helixFetch(
    `https://api.twitch.tv/helix/moderation/bans?${params.toString()}`,
    {
      method: "DELETE",
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not remove ban or timeout.",
      response.status,
      parseRetryAfterMs(response)
    )
  }
}

type HelixBlockedUserPayload = {
  user_id: string
  user_login: string
  user_name: string
}

type HelixBlockedUserListResponse = {
  data?: HelixBlockedUserPayload[]
  pagination?: { cursor?: string }
}

export async function fetchTwitchBlockedUsers({
  broadcasterId,
  accessToken,
  clientId,
}: {
  broadcasterId: string
  accessToken: string
  clientId: string
}): Promise<TwitchBlockedUser[]> {
  const blockedUsers: TwitchBlockedUser[] = []
  let cursor: string | undefined

  do {
    const params = new URLSearchParams({
      broadcaster_id: broadcasterId,
    })
    if (cursor) {
      params.set("after", cursor)
    }

    const response = await helixFetch(
      `https://api.twitch.tv/helix/users/blocks?${params.toString()}`,
      { headers: helixHeaders(accessToken, clientId) }
    )

    if (!response.ok) {
      throw new TwitchApiError(
        "Could not load blocked users.",
        response.status,
        parseRetryAfterMs(response)
      )
    }

    const payload = (await response.json()) as HelixBlockedUserListResponse
    for (const entry of payload.data ?? []) {
      blockedUsers.push({
        userId: entry.user_id,
        userLogin: entry.user_login,
        userName: entry.user_name,
      })
    }
    cursor = payload.pagination?.cursor
  } while (cursor)

  return blockedUsers
}

export async function blockTwitchUser({
  broadcasterId,
  userId,
  accessToken,
  clientId,
}: {
  broadcasterId: string
  userId: string
  accessToken: string
  clientId: string
}): Promise<void> {
  const params = new URLSearchParams({
    broadcaster_id: broadcasterId,
    user_id: userId,
  })

  const response = await helixFetch(
    `https://api.twitch.tv/helix/users/blocks?${params.toString()}`,
    {
      method: "PUT",
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not block user.",
      response.status,
      parseRetryAfterMs(response)
    )
  }
}

export async function unblockTwitchUser({
  broadcasterId,
  userId,
  accessToken,
  clientId,
}: {
  broadcasterId: string
  userId: string
  accessToken: string
  clientId: string
}): Promise<void> {
  const params = new URLSearchParams({
    broadcaster_id: broadcasterId,
    user_id: userId,
  })

  const response = await helixFetch(
    `https://api.twitch.tv/helix/users/blocks?${params.toString()}`,
    {
      method: "DELETE",
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not unblock user.",
      response.status,
      parseRetryAfterMs(response)
    )
  }
}

export async function setTwitchModeratorStatus({
  broadcasterId,
  userId,
  accessToken,
  clientId,
  moderated,
}: {
  broadcasterId: string
  userId: string
  accessToken: string
  clientId: string
  moderated: boolean
}): Promise<void> {
  const params = new URLSearchParams({
    broadcaster_id: broadcasterId,
    user_id: userId,
  })

  const response = await helixFetch(
    `https://api.twitch.tv/helix/moderation/moderators?${params.toString()}`,
    {
      method: moderated ? "POST" : "DELETE",
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      moderated ? "Could not add moderator." : "Could not remove moderator.",
      response.status,
      parseRetryAfterMs(response)
    )
  }
}

function parseChatBadgeSets(
  data:
    | Array<{
        set_id: string
        versions?: Array<{
          id: string
          title: string
          description: string
          image_url_1x: string
          image_url_2x: string
          image_url_4x: string
        }>
      }>
    | undefined
): TwitchChatBadgeSet[] {
  return (data ?? []).map((set) => ({
    setId: set.set_id,
    versions: (set.versions ?? []).map((version) => ({
      id: version.id,
      title: version.title,
      description: version.description,
      imageUrl: version.image_url_1x,
      imageUrl2x: version.image_url_2x,
      imageUrl4x: version.image_url_4x,
    })),
  }))
}

export type TwitchEmoteFormat = "static" | "animated"
export type TwitchEmoteAnimationSetting = "default" | TwitchEmoteFormat

export type TwitchChatEmote = {
  id: string
  name: string
  imageUrl: string
  formats: TwitchEmoteFormat[]
  tier?: string
  emoteType?: string
  ownerId?: string
}

const TWITCH_SUBSCRIPTION_EMOTE_TYPE = "subscriptions"
const TWITCH_FOLLOWER_EMOTE_TYPE = "follower"

export async function fetchGlobalChatEmotes(
  accessToken: string,
  clientId: string
): Promise<TwitchChatEmote[]> {
  const response = await helixFetch(
    "https://api.twitch.tv/helix/chat/emotes/global",
    {
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not load global Twitch emotes.",
      response.status,
      parseRetryAfterMs(response)
    )
  }

  const payload = (await response.json()) as HelixEmoteListResponse

  return parseHelixChatEmotes(payload.data)
}

export async function fetchChannelChatEmotes(
  broadcasterId: string,
  accessToken: string,
  clientId: string
): Promise<TwitchChatEmote[]> {
  const params = new URLSearchParams({ broadcaster_id: broadcasterId })
  const response = await helixFetch(
    `https://api.twitch.tv/helix/chat/emotes?${params.toString()}`,
    {
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    throw new TwitchApiError(
      "Could not load channel Twitch emotes.",
      response.status,
      parseRetryAfterMs(response)
    )
  }

  const payload = (await response.json()) as HelixEmoteListResponse

  return parseHelixChatEmotes(payload.data)
}

export async function fetchUserChatEmotes(
  userId: string,
  accessToken: string,
  clientId: string,
  broadcasterId?: string
): Promise<TwitchChatEmote[]> {
  const params = new URLSearchParams({ user_id: userId })
  if (broadcasterId) {
    params.set("broadcaster_id", broadcasterId)
  }

  return fetchPaginatedUserEmotes(params, accessToken, clientId)
}

/** All Twitch emotes the user can use in chat (paginated). Requires user:read:emotes. */
export async function fetchAllUserChatEmotes(
  userId: string,
  accessToken: string,
  clientId: string
): Promise<TwitchChatEmote[]> {
  return fetchUserChatEmotes(userId, accessToken, clientId)
}

export function isSubscriptionChannelEmote(emote: TwitchChatEmote): boolean {
  return emote.emoteType === TWITCH_SUBSCRIPTION_EMOTE_TYPE
}

export function isFollowerChannelEmote(emote: TwitchChatEmote): boolean {
  return emote.emoteType === TWITCH_FOLLOWER_EMOTE_TYPE
}

type HelixEmotePayload = {
  id: string
  name: string
  images?: { url_1x: string; url_2x: string; url_4x: string }
  format?: TwitchEmoteFormat[]
  scale?: string[]
  theme_mode?: string[]
  tier?: string
  emote_type?: string
  owner_id?: string
}

type HelixEmoteListResponse = {
  data?: HelixEmotePayload[]
  template?: string
  pagination?: { cursor?: string }
}

async function fetchPaginatedUserEmotes(
  baseParams: URLSearchParams,
  accessToken: string,
  clientId: string
): Promise<TwitchChatEmote[]> {
  const emotes: TwitchChatEmote[] = []
  let cursor: string | undefined

  do {
    const params = new URLSearchParams(baseParams)
    if (cursor) {
      params.set("after", cursor)
    }

    const response = await helixFetch(
      `https://api.twitch.tv/helix/chat/emotes/user?${params.toString()}`,
      { headers: helixHeaders(accessToken, clientId) }
    )

    if (!response.ok) {
      throw new TwitchApiError(
        "Could not load user Twitch emotes.",
        response.status,
        parseRetryAfterMs(response)
      )
    }

    const payload = (await response.json()) as HelixEmoteListResponse
    emotes.push(...parseHelixChatEmotes(payload.data, payload.template))
    cursor = payload.pagination?.cursor
  } while (cursor)

  return emotes
}

function parseHelixChatEmotes(
  data: HelixEmotePayload[] | undefined,
  template?: string
): TwitchChatEmote[] {
  return (data ?? []).map((emote) => {
    const formats = normalizeEmoteFormats(emote.format)
    return {
      id: emote.id,
      name: emote.name,
      imageUrl: resolveEmoteImageUrl(emote, template, formats),
      formats,
      tier: emote.tier,
      emoteType: emote.emote_type,
      ownerId: emote.owner_id,
    }
  })
}

function normalizeEmoteFormats(
  formats: TwitchEmoteFormat[] | undefined
): TwitchEmoteFormat[] {
  if (!formats || formats.length === 0) {
    return ["static"]
  }

  return formats
}

export function buildTwitchEmoteCdnUrl(
  emoteId: string,
  format: TwitchEmoteAnimationSetting = "default",
  themeMode: "light" | "dark" = "dark",
  scale = "1.0"
): string {
  return `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(emoteId)}/${format}/${themeMode}/${scale}`
}

export function prefersAnimatedTwitchEmote(
  formats: TwitchEmoteFormat[]
): boolean {
  return formats.includes("animated")
}

function resolveEmoteImageUrl(
  emote: HelixEmotePayload,
  template: string | undefined,
  formats: TwitchEmoteFormat[]
): string {
  const format = prefersAnimatedTwitchEmote(formats) ? "animated" : "static"

  if (emote.images?.url_1x) {
    if (format === "animated" && emote.images.url_1x.includes("/static/")) {
      return emote.images.url_1x.replace("/static/", "/animated/")
    }
    return emote.images.url_1x
  }

  if (template) {
    return template
      .replace(/\{\{id\}\}/g, emote.id)
      .replace(/\{\{format\}\}/g, format)
      .replace(/\{\{theme_mode\}\}/g, "dark")
      .replace(/\{\{scale\}\}/g, "1.0")
  }

  return buildTwitchEmoteCdnUrl(emote.id, format)
}

export type TwitchLiveStream = {
  id: string
  userId: string
  userLogin: string
  userName: string
  title: string
  gameName: string
  viewerCount: number
  startedAt: string
}

type HelixStreamPayload = {
  id: string
  user_id: string
  user_login: string
  user_name: string
  title: string
  game_name?: string
  viewer_count: number
  started_at: string
}

type HelixStreamListResponse = {
  data?: HelixStreamPayload[]
  pagination?: { cursor?: string }
}

function parseHelixLiveStream(stream: HelixStreamPayload): TwitchLiveStream {
  return {
    id: stream.id,
    userId: stream.user_id,
    userLogin: stream.user_login.toLowerCase(),
    userName: stream.user_name,
    title: stream.title,
    gameName: stream.game_name ?? "",
    viewerCount: stream.viewer_count,
    startedAt: stream.started_at,
  }
}

export async function fetchLiveStreamsByLogin(
  logins: string[],
  accessToken: string,
  clientId: string,
  options?: { signal?: AbortSignal }
): Promise<TwitchLiveStream[]> {
  const normalized = [
    ...new Set(
      logins.flatMap((login) => {
        const value = login.trim().replace(/^#/, "").toLowerCase()
        return value ? [value] : []
      })
    ),
  ]

  if (normalized.length === 0) {
    return []
  }

  const chunks: string[][] = []
  for (let index = 0; index < normalized.length; index += 100) {
    chunks.push(normalized.slice(index, index + 100))
  }

  const chunkResults = await Promise.all(
    chunks.map(async (chunk) => {
      const params = new URLSearchParams()
      for (const login of chunk) {
        params.append("user_login", login)
      }

      const response = await helixFetch(
        `https://api.twitch.tv/helix/streams?${params.toString()}`,
        {
          headers: helixHeaders(accessToken, clientId),
          signal: options?.signal,
        }
      )

      if (!response.ok) {
        throw new TwitchApiError(
          "Could not load live streams.",
          response.status,
          parseRetryAfterMs(response)
        )
      }

      const payload = (await response.json()) as HelixStreamListResponse
      return (payload.data ?? []).map(parseHelixLiveStream)
    })
  )

  return chunkResults.flat()
}

export type TwitchFollowedChannel = {
  id: string
  login: string
  displayName: string
  followedAt: string
}

type HelixFollowedChannelPayload = {
  broadcaster_id: string
  broadcaster_login: string
  broadcaster_name: string
  followed_at: string
}

type HelixFollowedChannelListResponse = {
  data?: HelixFollowedChannelPayload[]
  pagination?: { cursor?: string }
}

export const MAX_FOLLOWED_CHANNELS_PAGES = 20

export async function fetchTwitchFollowedChannels({
  userId,
  accessToken,
  clientId,
  onPage,
  maxPages = MAX_FOLLOWED_CHANNELS_PAGES,
  signal,
}: {
  userId: string
  accessToken: string
  clientId: string
  onPage?: (channels: TwitchFollowedChannel[]) => void
  maxPages?: number
  signal?: AbortSignal
}): Promise<TwitchFollowedChannel[]> {
  const channels: TwitchFollowedChannel[] = []
  const seenCursors = new Set<string>()
  let cursor: string | undefined
  let pages = 0

  do {
    const params = new URLSearchParams({
      user_id: userId,
      first: "100",
    })
    if (cursor) {
      params.set("after", cursor)
    }

    const response = await helixFetch(
      `https://api.twitch.tv/helix/channels/followed?${params.toString()}`,
      { headers: helixHeaders(accessToken, clientId), signal }
    )

    if (!response.ok) {
      throw new TwitchApiError(
        "Could not load followed channels.",
        response.status,
        parseRetryAfterMs(response)
      )
    }

    const payload = (await response.json()) as HelixFollowedChannelListResponse
    for (const entry of payload.data ?? []) {
      channels.push({
        id: entry.broadcaster_id,
        login: entry.broadcaster_login.toLowerCase(),
        displayName: entry.broadcaster_name,
        followedAt: entry.followed_at,
      })
    }
    onPage?.(channels)
    pages += 1
    const nextCursor = payload.pagination?.cursor
    if (!nextCursor || pages >= maxPages || seenCursors.has(nextCursor)) {
      break
    }
    seenCursors.add(nextCursor)
    cursor = nextCursor
  } while (cursor)

  return channels
}

export async function fetchFollowedLiveStreams({
  userId,
  accessToken,
  clientId,
  maxPages = MAX_FOLLOWED_CHANNELS_PAGES,
  signal,
}: {
  userId: string
  accessToken: string
  clientId: string
  maxPages?: number
  signal?: AbortSignal
}): Promise<TwitchLiveStream[]> {
  const streams: TwitchLiveStream[] = []
  const seenCursors = new Set<string>()
  let cursor: string | undefined
  let pages = 0

  do {
    const params = new URLSearchParams({
      user_id: userId,
      first: "100",
    })
    if (cursor) {
      params.set("after", cursor)
    }

    const response = await helixFetch(
      `https://api.twitch.tv/helix/streams/followed?${params.toString()}`,
      { headers: helixHeaders(accessToken, clientId), signal }
    )

    if (!response.ok) {
      throw new TwitchApiError(
        "Could not load followed live streams.",
        response.status,
        parseRetryAfterMs(response)
      )
    }

    const payload = (await response.json()) as HelixStreamListResponse
    streams.push(...(payload.data ?? []).map(parseHelixLiveStream))
    pages += 1
    const nextCursor = payload.pagination?.cursor
    if (!nextCursor || pages >= maxPages || seenCursors.has(nextCursor)) {
      break
    }
    seenCursors.add(nextCursor)
    cursor = nextCursor
  } while (cursor)

  return streams
}

export type TwitchChannelInformation = {
  broadcasterId: string
  broadcasterLogin: string
  title: string
  gameName: string
  gameId: string
}

export async function fetchChannelsByBroadcasterId(
  broadcasterIds: string[],
  accessToken: string,
  clientId: string,
  options?: { signal?: AbortSignal }
): Promise<TwitchChannelInformation[]> {
  const normalized = [
    ...new Set(
      broadcasterIds.flatMap((id) => {
        const value = id.trim()
        return value ? [value] : []
      })
    ),
  ]

  if (normalized.length === 0) {
    return []
  }

  const chunks: string[][] = []
  for (let index = 0; index < normalized.length; index += 100) {
    chunks.push(normalized.slice(index, index + 100))
  }

  const chunkResults = await Promise.all(
    chunks.map(async (chunk) => {
      const params = new URLSearchParams()
      for (const broadcasterId of chunk) {
        params.append("broadcaster_id", broadcasterId)
      }

      const response = await helixFetch(
        `https://api.twitch.tv/helix/channels?${params.toString()}`,
        {
          headers: helixHeaders(accessToken, clientId),
          signal: options?.signal,
        }
      )

      if (!response.ok) {
        throw new TwitchApiError(
          "Could not load channel information.",
          response.status,
          parseRetryAfterMs(response)
        )
      }

      const payload = (await response.json()) as {
        data?: Array<{
          broadcaster_id: string
          broadcaster_login: string
          title: string
          game_name: string
          game_id: string
        }>
      }

      return (payload.data ?? []).map((channel) => ({
        broadcasterId: channel.broadcaster_id,
        broadcasterLogin: channel.broadcaster_login.toLowerCase(),
        title: channel.title ?? "",
        gameName: channel.game_name ?? "",
        gameId: channel.game_id ?? "",
      }))
    })
  )

  return chunkResults.flat()
}

export type TwitchChatSettings = {
  slowMode: boolean
  slowModeWaitTime: number | null
  followerMode: boolean
  followerModeDuration: number | null
  subscriberMode: boolean
  emoteMode: boolean
  uniqueChatMode: boolean
}

export type TwitchCommercialResult = {
  length: number
  message: string
  retryAfter: number
}

export type TwitchStreamMarker = {
  id: string
  createdAt: string
  positionSeconds: number
  description: string
}

async function throwTwitchApiError(
  response: Response,
  fallback: string
): Promise<never> {
  let message = fallback
  try {
    const payload = (await response.json()) as { message?: string }
    if (payload.message?.trim()) {
      message = payload.message.trim()
    }
  } catch {
    // ignore parse errors
  }
  throw new TwitchApiError(
    message,
    response.status,
    parseRetryAfterMs(response)
  )
}

export async function deleteTwitchChatMessage({
  broadcasterId,
  moderatorId,
  messageId,
  accessToken,
  clientId,
}: {
  broadcasterId: string
  moderatorId: string
  messageId: string
  accessToken: string
  clientId: string
}): Promise<void> {
  const params = new URLSearchParams({
    broadcaster_id: broadcasterId,
    moderator_id: moderatorId,
    message_id: messageId,
  })

  const response = await helixFetch(
    `https://api.twitch.tv/helix/moderation/chat?${params.toString()}`,
    {
      method: "DELETE",
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(response, "Could not delete message.")
  }
}

export async function fetchTwitchChatColor({
  userId,
  accessToken,
  clientId,
}: {
  userId: string
  accessToken: string
  clientId: string
}): Promise<string | null> {
  const id = userId.trim()
  if (!id) {
    return null
  }

  const params = new URLSearchParams({ user_id: id })
  const response = await helixFetch(
    `https://api.twitch.tv/helix/chat/color?${params.toString()}`,
    { headers: helixHeaders(accessToken, clientId) }
  )

  if (!response.ok) {
    return null
  }

  const payload = (await response.json()) as {
    data?: Array<{ color?: string }>
  }
  const color = payload.data?.[0]?.color?.trim()
  return color || null
}

export async function manageHeldAutomodMessage({
  moderatorUserId,
  msgId,
  action,
  accessToken,
  clientId,
}: {
  moderatorUserId: string
  msgId: string
  action: "ALLOW" | "DENY"
  accessToken: string
  clientId: string
}): Promise<void> {
  const response = await helixFetch(
    "https://api.twitch.tv/helix/moderation/automod/message",
    {
      method: "POST",
      headers: helixJsonHeaders(accessToken, clientId),
      body: JSON.stringify({
        user_id: moderatorUserId,
        msg_id: msgId,
        action,
      }),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(
      response,
      action === "ALLOW"
        ? "Could not approve AutoMod message."
        : "Could not deny AutoMod message."
    )
  }
}

export async function clearTwitchChat({
  broadcasterId,
  moderatorId,
  accessToken,
  clientId,
}: {
  broadcasterId: string
  moderatorId: string
  accessToken: string
  clientId: string
}): Promise<void> {
  const params = new URLSearchParams({
    broadcaster_id: broadcasterId,
    moderator_id: moderatorId,
  })

  const response = await helixFetch(
    `https://api.twitch.tv/helix/moderation/chat?${params.toString()}`,
    {
      method: "DELETE",
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(response, "Could not clear chat.")
  }
}

export async function updateTwitchChatSettings({
  broadcasterId,
  moderatorId,
  accessToken,
  clientId,
  settings,
}: {
  broadcasterId: string
  moderatorId: string
  accessToken: string
  clientId: string
  settings: {
    slowMode?: boolean
    slowModeWaitTime?: number
    followerMode?: boolean
    followerModeDuration?: number
    subscriberMode?: boolean
    emoteMode?: boolean
    uniqueChatMode?: boolean
  }
}): Promise<void> {
  const params = new URLSearchParams({
    broadcaster_id: broadcasterId,
    moderator_id: moderatorId,
  })

  const body: Record<string, boolean | number> = {}
  if (settings.slowMode !== undefined) {
    body.slow_mode = settings.slowMode
  }
  if (settings.slowModeWaitTime !== undefined) {
    body.slow_mode_wait_time = settings.slowModeWaitTime
  }
  if (settings.followerMode !== undefined) {
    body.follower_mode = settings.followerMode
  }
  if (settings.followerModeDuration !== undefined) {
    body.follower_mode_duration = settings.followerModeDuration
  }
  if (settings.subscriberMode !== undefined) {
    body.subscriber_mode = settings.subscriberMode
  }
  if (settings.emoteMode !== undefined) {
    body.emote_mode = settings.emoteMode
  }
  if (settings.uniqueChatMode !== undefined) {
    body.unique_chat_mode = settings.uniqueChatMode
  }

  const response = await helixFetch(
    `https://api.twitch.tv/helix/chat/settings?${params.toString()}`,
    {
      method: "PATCH",
      headers: helixJsonHeaders(accessToken, clientId),
      body: JSON.stringify(body),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(response, "Could not update chat settings.")
  }
}

export async function sendTwitchChatAnnouncement({
  broadcasterId,
  moderatorId,
  message,
  color,
  accessToken,
  clientId,
}: {
  broadcasterId: string
  moderatorId: string
  message: string
  color?: string
  accessToken: string
  clientId: string
}): Promise<void> {
  const params = new URLSearchParams({
    broadcaster_id: broadcasterId,
    moderator_id: moderatorId,
  })
  const body: { message: string; color?: string } = { message }
  if (color) {
    body.color = color
  }

  const response = await helixFetch(
    `https://api.twitch.tv/helix/chat/announcements?${params.toString()}`,
    {
      method: "POST",
      headers: helixJsonHeaders(accessToken, clientId),
      body: JSON.stringify(body),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(response, "Could not send announcement.")
  }
}

export async function sendTwitchShoutout({
  fromBroadcasterId,
  toBroadcasterId,
  moderatorId,
  accessToken,
  clientId,
}: {
  fromBroadcasterId: string
  toBroadcasterId: string
  moderatorId: string
  accessToken: string
  clientId: string
}): Promise<void> {
  const params = new URLSearchParams({
    from_broadcaster_id: fromBroadcasterId,
    to_broadcaster_id: toBroadcasterId,
    moderator_id: moderatorId,
  })

  const response = await helixFetch(
    `https://api.twitch.tv/helix/chat/shoutouts?${params.toString()}`,
    {
      method: "POST",
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(response, "Could not send shoutout.")
  }
}

export async function startTwitchCommercial({
  broadcasterId,
  length,
  accessToken,
  clientId,
}: {
  broadcasterId: string
  length: number
  accessToken: string
  clientId: string
}): Promise<TwitchCommercialResult> {
  const response = await helixFetch(
    "https://api.twitch.tv/helix/channels/commercial",
    {
      method: "POST",
      headers: helixJsonHeaders(accessToken, clientId),
      body: JSON.stringify({ broadcaster_id: broadcasterId, length }),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(response, "Could not start commercial.")
  }

  const payload = (await response.json()) as {
    data?: Array<{
      length: number
      message: string
      retry_after: number
    }>
  }
  const entry = payload.data?.[0]
  return {
    length: entry?.length ?? length,
    message: entry?.message ?? "",
    retryAfter: entry?.retry_after ?? 0,
  }
}

export async function createTwitchStreamMarker({
  userId,
  description,
  accessToken,
  clientId,
}: {
  userId: string
  description?: string
  accessToken: string
  clientId: string
}): Promise<TwitchStreamMarker> {
  const body: { user_id: string; description?: string } = { user_id: userId }
  if (description?.trim()) {
    body.description = description.trim().slice(0, 140)
  }

  const response = await helixFetch(
    "https://api.twitch.tv/helix/streams/markers",
    {
      method: "POST",
      headers: helixJsonHeaders(accessToken, clientId),
      body: JSON.stringify(body),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(response, "Could not create stream marker.")
  }

  const payload = (await response.json()) as {
    data?: Array<{
      id: string
      created_at: string
      position_seconds: number
      description: string
    }>
  }
  const entry = payload.data?.[0]
  if (!entry) {
    throw new TwitchApiError("Stream marker response was empty.", 500)
  }

  return {
    id: String(entry.id),
    createdAt: entry.created_at,
    positionSeconds: entry.position_seconds,
    description: entry.description ?? "",
  }
}

export async function startTwitchRaid({
  fromBroadcasterId,
  toBroadcasterId,
  accessToken,
  clientId,
}: {
  fromBroadcasterId: string
  toBroadcasterId: string
  accessToken: string
  clientId: string
}): Promise<void> {
  const params = new URLSearchParams({
    from_broadcaster_id: fromBroadcasterId,
    to_broadcaster_id: toBroadcasterId,
  })

  const response = await helixFetch(
    `https://api.twitch.tv/helix/raids?${params.toString()}`,
    {
      method: "POST",
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(response, "Could not start raid.")
  }
}

export async function cancelTwitchRaid({
  broadcasterId,
  accessToken,
  clientId,
}: {
  broadcasterId: string
  accessToken: string
  clientId: string
}): Promise<void> {
  const params = new URLSearchParams({ broadcaster_id: broadcasterId })

  const response = await helixFetch(
    `https://api.twitch.tv/helix/raids?${params.toString()}`,
    {
      method: "DELETE",
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(response, "Could not cancel raid.")
  }
}

export async function setTwitchVipStatus({
  broadcasterId,
  userId,
  accessToken,
  clientId,
  isVip,
}: {
  broadcasterId: string
  userId: string
  accessToken: string
  clientId: string
  isVip: boolean
}): Promise<void> {
  const params = new URLSearchParams({
    broadcaster_id: broadcasterId,
    user_id: userId,
  })

  const response = await helixFetch(
    `https://api.twitch.tv/helix/channels/vips?${params.toString()}`,
    {
      method: isVip ? "POST" : "DELETE",
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(
      response,
      isVip ? "Could not add VIP." : "Could not remove VIP."
    )
  }
}

export type TwitchEventSubTransport = {
  method: "websocket"
  session_id: string
}

export type TwitchEventSubSubscriptionRequest = {
  type: string
  version: string
  condition: Record<string, string>
  transport: TwitchEventSubTransport
}

export type TwitchEventSubSubscription = {
  id: string
  status: string
  type: string
  version: string
  condition: Record<string, string>
  createdAt: string
}

export async function createTwitchEventSubSubscription({
  accessToken,
  clientId,
  subscription,
}: {
  accessToken: string
  clientId: string
  subscription: TwitchEventSubSubscriptionRequest
}): Promise<TwitchEventSubSubscription> {
  const response = await helixFetch(
    "https://api.twitch.tv/helix/eventsub/subscriptions",
    {
      method: "POST",
      headers: helixJsonHeaders(accessToken, clientId),
      body: JSON.stringify(subscription),
    }
  )

  if (!response.ok) {
    await throwTwitchApiError(
      response,
      `Could not create EventSub subscription (${subscription.type}).`
    )
  }

  const payload = (await response.json()) as {
    data?: Array<{
      id: string
      status: string
      type: string
      version: string
      condition?: Record<string, string>
      created_at: string
    }>
  }

  const created = payload.data?.[0]
  if (!created) {
    throw new TwitchApiError(
      `EventSub subscription response was empty (${subscription.type}).`,
      500
    )
  }

  return {
    id: created.id,
    status: created.status,
    type: created.type,
    version: created.version,
    condition: created.condition ?? subscription.condition,
    createdAt: created.created_at,
  }
}

export async function deleteTwitchEventSubSubscription({
  accessToken,
  clientId,
  subscriptionId,
}: {
  accessToken: string
  clientId: string
  subscriptionId: string
}): Promise<void> {
  const params = new URLSearchParams({ id: subscriptionId })
  const response = await helixFetch(
    `https://api.twitch.tv/helix/eventsub/subscriptions?${params.toString()}`,
    {
      method: "DELETE",
      headers: helixHeaders(accessToken, clientId),
    }
  )

  if (!response.ok && response.status !== 404) {
    await throwTwitchApiError(
      response,
      "Could not delete EventSub subscription."
    )
  }
}

function helixHeaders(accessToken: string, clientId: string): HeadersInit {
  return {
    Authorization: `Bearer ${accessToken}`,
    "Client-Id": clientId,
  }
}

function helixJsonHeaders(accessToken: string, clientId: string): HeadersInit {
  return {
    ...helixHeaders(accessToken, clientId),
    "Content-Type": "application/json",
  }
}
