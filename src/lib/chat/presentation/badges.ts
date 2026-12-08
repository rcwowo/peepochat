import { safeStorage } from "@/lib/peepochat/safe-storage"
import {
  fetchChannelChatBadges,
  fetchGlobalChatBadges,
  type TwitchChatBadgeSet,
} from "@/lib/twitch/auth/api"
import type { TwitchBadge } from "@/lib/twitch/chat/chat"

const GLOBAL_CACHE_KEY = "peepochat::badges::global"
const CHANNEL_CACHE_PREFIX = "peepochat::badges::channel::"
const CHANNEL_CACHE_INDEX_KEY = "peepochat::badges::channel-index"
const GLOBAL_TTL_MS = 3 * 24 * 60 * 60 * 1000
const CHANNEL_TTL_MS = 24 * 60 * 60 * 1000
export const MAX_CACHED_CHANNEL_BADGE_SETS = 40

export type ResolvedChatBadge = {
  id: string
  setId: string
  version: string
  title: string
  description: string
  imageUrl: string
  imageUrl2x: string
}

export type ChatBadgeCatalog = Map<string, ResolvedChatBadge>

type CachedBadgeSets = {
  cachedAt: string
  sets: TwitchChatBadgeSet[]
}

export function createEmptyBadgeCatalog(): ChatBadgeCatalog {
  return new Map()
}

export function badgeCatalogKey(setId: string, version: string) {
  return `${setId}:${version}`
}

export function buildBadgeCatalog(
  sets: TwitchChatBadgeSet[]
): ChatBadgeCatalog {
  const catalog = createEmptyBadgeCatalog()

  for (const set of sets) {
    for (const version of set.versions) {
      catalog.set(badgeCatalogKey(set.setId, version.id), {
        id: badgeCatalogKey(set.setId, version.id),
        setId: set.setId,
        version: version.id,
        title: version.title,
        description: version.description,
        imageUrl: version.imageUrl,
        imageUrl2x: version.imageUrl2x,
      })
    }
  }

  return catalog
}

export function mergeBadgeCatalogs(
  globalCatalog: ChatBadgeCatalog,
  channelCatalog: ChatBadgeCatalog
): ChatBadgeCatalog {
  return new Map([...globalCatalog, ...channelCatalog])
}

export function resolveMessageBadges(
  badges: TwitchBadge[],
  catalog: ChatBadgeCatalog
): ResolvedChatBadge[] {
  const resolved: ResolvedChatBadge[] = []

  for (const badge of badges) {
    const entry = catalog.get(badgeCatalogKey(badge.set, badge.version))
    if (entry) {
      resolved.push(entry)
    }
  }

  return resolved
}

export async function loadGlobalBadgeCatalog(
  accessToken: string,
  clientId: string,
  force = false
): Promise<ChatBadgeCatalog> {
  if (!force) {
    const cached = readCachedSets(GLOBAL_CACHE_KEY, GLOBAL_TTL_MS)
    if (cached) {
      return buildBadgeCatalog(cached)
    }
  }

  const sets = await fetchGlobalChatBadges(accessToken, clientId)
  writeCachedSets(GLOBAL_CACHE_KEY, sets)
  return buildBadgeCatalog(sets)
}

export async function loadChannelBadgeCatalog(
  broadcasterId: string,
  accessToken: string,
  clientId: string,
  force = false
): Promise<ChatBadgeCatalog> {
  const cacheKey = `${CHANNEL_CACHE_PREFIX}${broadcasterId}`

  if (!force) {
    const cached = readCachedSets(cacheKey, CHANNEL_TTL_MS)
    if (cached) {
      touchChannelBadgeCacheKey(cacheKey)
      return buildBadgeCatalog(cached)
    }
  }

  const sets = await fetchChannelChatBadges(
    broadcasterId,
    accessToken,
    clientId
  )
  writeChannelCachedSets(cacheKey, sets)
  return buildBadgeCatalog(sets)
}

function readCachedSets(
  key: string,
  ttlMs: number
): TwitchChatBadgeSet[] | null {
  const stored = safeStorage.get(key)
  if (!stored.ok || !stored.value) {
    return null
  }

  try {
    const parsed = JSON.parse(stored.value) as CachedBadgeSets
    const cachedAt = Date.parse(parsed.cachedAt)
    if (Number.isNaN(cachedAt) || Date.now() - cachedAt > ttlMs) {
      safeStorage.remove(key)
      return null
    }

    return parsed.sets
  } catch {
    return null
  }
}

function readChannelCacheIndex(): string[] {
  const stored = safeStorage.get(CHANNEL_CACHE_INDEX_KEY)
  if (!stored.ok || !stored.value) {
    return []
  }

  try {
    const parsed = JSON.parse(stored.value) as unknown
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter(
      (entry): entry is string =>
        typeof entry === "string" && entry.startsWith(CHANNEL_CACHE_PREFIX)
    )
  } catch {
    return []
  }
}

function readCachedTimestampMs(key: string): number {
  const stored = safeStorage.get(key)
  if (!stored.ok || !stored.value) {
    return 0
  }
  try {
    const parsed = JSON.parse(stored.value) as { cachedAt?: unknown }
    if (typeof parsed.cachedAt !== "string") {
      return 0
    }
    const time = Date.parse(parsed.cachedAt)
    return Number.isFinite(time) ? time : 0
  } catch {
    return 0
  }
}

function reconcileChannelBadgeIndex(
  activeKey: string,
  maxEntries: number
): string[] {
  const existingKeys = new Set(safeStorage.keys(CHANNEL_CACHE_PREFIX))
  const indexed = readChannelCacheIndex().filter(
    (key) => key !== activeKey && existingKeys.has(key)
  )
  const indexedSet = new Set(indexed)

  const unindexed = [...existingKeys]
    .filter((key) => key !== activeKey && !indexedSet.has(key))
    .sort((a, b) => readCachedTimestampMs(a) - readCachedTimestampMs(b))

  const ordered = [...unindexed, ...indexed, activeKey]

  while (ordered.length > maxEntries) {
    const oldest = ordered.shift()
    if (oldest && oldest !== activeKey) {
      safeStorage.remove(oldest)
    }
  }

  safeStorage.set(CHANNEL_CACHE_INDEX_KEY, JSON.stringify(ordered))
  return ordered
}

function touchChannelBadgeCacheKey(
  key: string,
  maxEntries = MAX_CACHED_CHANNEL_BADGE_SETS
) {
  reconcileChannelBadgeIndex(key, maxEntries)
}

function writeChannelCachedSets(
  key: string,
  sets: TwitchChatBadgeSet[],
  maxEntries = MAX_CACHED_CHANNEL_BADGE_SETS
) {
  const payload = JSON.stringify({
    cachedAt: new Date().toISOString(),
    sets,
  } satisfies CachedBadgeSets)

  if (!safeStorage.set(key, payload)) {
    const existing = reconcileChannelBadgeIndex(
      key,
      Math.max(1, maxEntries - 1)
    )
    const evictCount = Math.max(1, Math.ceil(existing.length / 2))
    let evicted = 0
    for (const candidate of existing) {
      if (candidate === key) continue
      safeStorage.remove(candidate)
      evicted += 1
      if (evicted >= evictCount) break
    }
    if (!safeStorage.set(key, payload)) {
      return
    }
  }

  reconcileChannelBadgeIndex(key, maxEntries)
}

function writeCachedSets(key: string, sets: TwitchChatBadgeSet[]) {
  const payload: CachedBadgeSets = {
    cachedAt: new Date().toISOString(),
    sets,
  }

  safeStorage.set(key, JSON.stringify(payload))
}
