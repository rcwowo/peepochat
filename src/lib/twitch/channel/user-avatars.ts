import { fetchTwitchUsersByLogin } from "@/lib/twitch/auth/api"

const AVATAR_FLUSH_MS = 32
const AVATAR_CHUNK_SIZE = 100
export const AVATAR_NEGATIVE_TTL_MS = 60_000

const avatarCache = new Map<string, string | null>()
const avatarFailedAt = new Map<string, number>()
const avatarInflight = new Map<string, Promise<string | null>>()
const queuedLogins = new Set<string>()
const queuedResolvers = new Map<string, Array<(url: string | null) => void>>()

let flushTimer: ReturnType<typeof setTimeout> | null = null
let queuedAuth: { accessToken: string; clientId: string } | null = null
let cacheGeneration = 0
const listeners = new Set<() => void>()

function isActiveAvatarFailure(key: string): boolean {
  const failedAt = avatarFailedAt.get(key)
  if (failedAt === undefined) {
    return false
  }
  if (Date.now() - failedAt < AVATAR_NEGATIVE_TTL_MS) {
    return true
  }
  avatarFailedAt.delete(key)
  return false
}

export function clearUserAvatarCache() {
  cacheGeneration += 1
  if (flushTimer !== null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  avatarCache.clear()
  avatarFailedAt.clear()
  avatarInflight.clear()
  queuedLogins.clear()
  queuedAuth = null
  for (const waiters of queuedResolvers.values()) {
    for (const resolve of waiters) {
      resolve(null)
    }
  }
  queuedResolvers.clear()
  notifyListeners()
}

function notifyListeners() {
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeToUserAvatars(onStoreChange: () => void) {
  listeners.add(onStoreChange)
  return () => {
    listeners.delete(onStoreChange)
  }
}

export function getCachedUserAvatarUrl(
  login: string
): string | null | undefined {
  const key = login.trim().replace(/^#/, "").toLowerCase()
  if (!key) {
    return null
  }
  if (avatarCache.has(key)) {
    return avatarCache.get(key)
  }
  if (isActiveAvatarFailure(key)) {
    return null
  }
  return undefined
}

export function fetchUserAvatarUrl(
  login: string,
  accessToken: string,
  clientId: string
): Promise<string | null> {
  const key = login.trim().replace(/^#/, "").toLowerCase()
  if (!key) {
    return Promise.resolve(null)
  }

  if (avatarCache.has(key)) {
    return Promise.resolve(avatarCache.get(key) ?? null)
  }

  if (isActiveAvatarFailure(key)) {
    return Promise.resolve(null)
  }

  const existing = avatarInflight.get(key)
  if (existing) {
    return existing
  }

  const promise = new Promise<string | null>((resolve) => {
    const waiters = queuedResolvers.get(key)
    if (waiters) {
      waiters.push(resolve)
    } else {
      queuedResolvers.set(key, [resolve])
    }
    queuedLogins.add(key)
    queuedAuth = { accessToken, clientId }
    if (flushTimer === null) {
      flushTimer = setTimeout(flushQueuedAvatars, AVATAR_FLUSH_MS)
    }
  })

  avatarInflight.set(key, promise)
  return promise
}

async function flushQueuedAvatars() {
  flushTimer = null
  const generation = cacheGeneration
  const auth = queuedAuth
  const logins = [...queuedLogins]
  queuedLogins.clear()
  queuedAuth = null

  if (!auth || logins.length === 0) {
    return
  }

  const chunks: string[][] = []
  for (let index = 0; index < logins.length; index += AVATAR_CHUNK_SIZE) {
    chunks.push(logins.slice(index, index + AVATAR_CHUNK_SIZE))
  }

  const results = await Promise.allSettled(
    chunks.map((chunk) =>
      fetchTwitchUsersByLogin(chunk, auth.accessToken, auth.clientId)
    )
  )

  if (generation !== cacheGeneration) {
    return
  }

  results.forEach((result, index) => {
    const chunk = chunks[index] ?? []
    if (result.status === "rejected") {
      for (const login of chunk) {
        failAvatar(login)
      }
      return
    }

    const found = new Map<string, string>()
    for (const user of result.value) {
      const url = user.profileImageUrl.trim()
      if (url) {
        found.set(user.login.toLowerCase(), url)
      }
    }
    for (const login of chunk) {
      settleAvatar(login, found.get(login) ?? null)
    }
  })
}

function settleAvatar(login: string, url: string | null) {
  avatarFailedAt.delete(login)
  avatarCache.set(login, url)
  avatarInflight.delete(login)
  const waiters = queuedResolvers.get(login)
  queuedResolvers.delete(login)
  if (waiters) {
    for (const resolve of waiters) {
      resolve(url)
    }
  }
  notifyListeners()
}

function failAvatar(login: string) {
  avatarFailedAt.set(login, Date.now())
  avatarInflight.delete(login)
  const waiters = queuedResolvers.get(login)
  queuedResolvers.delete(login)
  if (waiters) {
    for (const resolve of waiters) {
      resolve(null)
    }
  }
  notifyListeners()
}
