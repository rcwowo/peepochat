import { devLoggedFetch } from "@/lib/dev-logger"
import {
  createRequestSignal,
  DEFAULT_REQUEST_TIMEOUT_MS,
} from "@/lib/twitch/auth/helix-fetch"

const IVR_BASE_URL = "https://api.ivr.fi/v2/twitch"
const IVR_SUBAGE_CACHE_TTL_MS = 60_000
const IVR_MODVIP_DEFAULT_TTL_MS = 60_000
const IVR_MODVIP_MIN_TTL_MS = 30_000
const IVR_MODVIP_MAX_TTL_MS = 300_000
const IVR_SUBAGE_CACHE_LIMIT = 256
const IVR_MODVIP_CACHE_LIMIT = 128

const subageInflight = new Map<string, Promise<IvrTwitchSubage | null>>()
const subageCache = new Map<
  string,
  { value: IvrTwitchSubage | null; expiresAt: number }
>()
const modVipInflight = new Map<string, Promise<IvrTwitchModVip>>()
const modVipCache = new Map<
  string,
  { value: IvrTwitchModVip; expiresAt: number }
>()

function setBoundedCache<T>(
  cache: Map<string, T>,
  key: string,
  value: T,
  limit: number
) {
  if (!cache.has(key) && cache.size >= limit) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) {
      cache.delete(oldest)
    }
  }
  cache.set(key, value)
}

export function clearIvrCache(channelLogin?: string) {
  if (!channelLogin) {
    subageInflight.clear()
    subageCache.clear()
    modVipInflight.clear()
    modVipCache.clear()
    return
  }

  const normalized = channelLogin.trim().replace(/^#|@/g, "").toLowerCase()
  if (!normalized) {
    return
  }

  modVipCache.delete(normalized)
  modVipInflight.delete(normalized)
  const suffix = `\0${normalized}`
  for (const key of subageCache.keys()) {
    if (key.endsWith(suffix)) {
      subageCache.delete(key)
    }
  }
  for (const key of subageInflight.keys()) {
    if (key.endsWith(suffix)) {
      subageInflight.delete(key)
    }
  }
}

export type IvrTwitchIdentity = {
  id: string
  login: string
  displayName: string
}

export type IvrTwitchSubagePeriod = {
  elapsedDays: number
  daysRemaining: number
  months: number
  end: string
  start: string
}

export type IvrTwitchSubage = {
  user: IvrTwitchIdentity
  channel: IvrTwitchIdentity
  statusHidden: boolean
  streak: IvrTwitchSubagePeriod | null
  cumulative: IvrTwitchSubagePeriod | null
  meta: unknown
}

export type IvrTwitchUserProfile = {
  id: string
  login: string
  displayName: string
  bannerImageUrl: string
}

export type IvrTwitchModVipEntry = {
  id: string
  login: string
  displayName: string
  grantedAt: string
}

export type IvrTwitchModVip = {
  mods: IvrTwitchModVipEntry[]
  vips: IvrTwitchModVipEntry[]
  ttl: number | null
}

export class IvrApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = "IvrApiError"
    this.status = status
  }
}

export async function fetchIvrTwitchSubage({
  userLogin,
  channelLogin,
}: {
  userLogin: string
  channelLogin: string
}): Promise<IvrTwitchSubage | null> {
  const user = userLogin.trim().replace(/^#|@/g, "").toLowerCase()
  const channel = channelLogin.trim().replace(/^#|@/g, "").toLowerCase()
  if (!user || !channel) {
    return null
  }

  const cacheKey = `${user}\0${channel}`
  const cached = subageCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }
  if (cached) {
    subageCache.delete(cacheKey)
  }

  const inflight = subageInflight.get(cacheKey)
  if (inflight) {
    return inflight
  }

  const request = (async (): Promise<IvrTwitchSubage | null> => {
    const response = await devLoggedFetch(
      `${IVR_BASE_URL}/subage/${encodeURIComponent(user)}/${encodeURIComponent(channel)}`,
      { signal: createRequestSignal(DEFAULT_REQUEST_TIMEOUT_MS) }
    )

    if (response.status === 404) {
      setBoundedCache(
        subageCache,
        cacheKey,
        { value: null, expiresAt: Date.now() + IVR_SUBAGE_CACHE_TTL_MS },
        IVR_SUBAGE_CACHE_LIMIT
      )
      return null
    }
    if (!response.ok) {
      throw new IvrApiError("Could not load subage from IVR.", response.status)
    }

    const result = (await response.json()) as IvrTwitchSubage
    setBoundedCache(
      subageCache,
      cacheKey,
      { value: result, expiresAt: Date.now() + IVR_SUBAGE_CACHE_TTL_MS },
      IVR_SUBAGE_CACHE_LIMIT
    )
    return result
  })().finally(() => {
    if (subageInflight.get(cacheKey) === request) {
      subageInflight.delete(cacheKey)
    }
  })

  subageInflight.set(cacheKey, request)
  return request
}

export async function fetchIvrTwitchUserProfile({
  userLogin,
}: {
  userLogin: string
}): Promise<IvrTwitchUserProfile | null> {
  const login = userLogin.trim().replace(/^#|@/g, "").toLowerCase()
  if (!login) {
    return null
  }

  const url = new URL(`${IVR_BASE_URL}/user`)
  url.searchParams.set("login", login)

  const response = await devLoggedFetch(url, {
    signal: createRequestSignal(DEFAULT_REQUEST_TIMEOUT_MS),
  })
  if (response.status === 404) {
    return null
  }
  if (!response.ok) {
    throw new IvrApiError(
      "Could not load Twitch user profile from IVR.",
      response.status
    )
  }

  const payload = (await response.json()) as unknown
  const entry = Array.isArray(payload) ? payload[0] : payload
  if (!entry || typeof entry !== "object") {
    return null
  }

  const record = entry as Record<string, unknown>
  return {
    id: readString(record, ["id"]) ?? "",
    login: readString(record, ["login"]) ?? login,
    displayName: readString(record, ["displayName", "display_name"]) ?? login,
    bannerImageUrl:
      readString(record, [
        "banner",
        "profileBanner",
        "profileBannerUrl",
        "profile_banner",
        "profile_banner_url",
        "bannerImageUrl",
      ]) ?? "",
  }
}

export async function fetchIvrTwitchModVip(
  channelLogin: string
): Promise<IvrTwitchModVip> {
  const channel = channelLogin.trim().replace(/^#|@/g, "").toLowerCase()
  if (!channel) {
    throw new IvrApiError("Channel login is required.", 400)
  }

  const cached = modVipCache.get(channel)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }
  if (cached) {
    modVipCache.delete(channel)
  }

  const inflight = modVipInflight.get(channel)
  if (inflight) {
    return inflight
  }

  const request = (async (): Promise<IvrTwitchModVip> => {
    const response = await devLoggedFetch(
      `${IVR_BASE_URL}/modvip/${encodeURIComponent(channel)}`,
      { signal: createRequestSignal(DEFAULT_REQUEST_TIMEOUT_MS) }
    )

    if (response.status === 404) {
      const empty: IvrTwitchModVip = { mods: [], vips: [], ttl: null }
      setBoundedCache(
        modVipCache,
        channel,
        { value: empty, expiresAt: Date.now() + IVR_MODVIP_DEFAULT_TTL_MS },
        IVR_MODVIP_CACHE_LIMIT
      )
      return empty
    }

    if (!response.ok) {
      throw new IvrApiError(
        "Could not load moderators and VIPs from IVR.",
        response.status
      )
    }

    const payload = (await response.json()) as {
      mods?: unknown
      vips?: unknown
      ttl?: unknown
    }

    const ttlSeconds = typeof payload.ttl === "number" ? payload.ttl : null
    const result: IvrTwitchModVip = {
      mods: parseIvrModVipEntries(payload.mods),
      vips: parseIvrModVipEntries(payload.vips),
      ttl: ttlSeconds,
    }
    const cacheTtlMs =
      ttlSeconds !== null && ttlSeconds > 0
        ? Math.min(
            IVR_MODVIP_MAX_TTL_MS,
            Math.max(IVR_MODVIP_MIN_TTL_MS, ttlSeconds * 1000)
          )
        : IVR_MODVIP_DEFAULT_TTL_MS
    setBoundedCache(
      modVipCache,
      channel,
      { value: result, expiresAt: Date.now() + cacheTtlMs },
      IVR_MODVIP_CACHE_LIMIT
    )
    return result
  })().finally(() => {
    if (modVipInflight.get(channel) === request) {
      modVipInflight.delete(channel)
    }
  })

  modVipInflight.set(channel, request)
  return request
}

function parseIvrModVipEntries(value: unknown): IvrTwitchModVipEntry[] {
  if (!Array.isArray(value)) {
    return []
  }

  const entries: IvrTwitchModVipEntry[] = []

  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue
    }

    const record = item as Record<string, unknown>
    const login = readString(record, ["login"])
    if (!login) {
      continue
    }

    entries.push({
      id: readString(record, ["id"]) ?? "",
      login,
      displayName: readString(record, ["displayName", "display_name"]) ?? login,
      grantedAt: readString(record, ["grantedAt", "granted_at"]) ?? "",
    })
  }

  return entries
}

function readString(record: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === "string") {
      return value
    }
  }
  return null
}
