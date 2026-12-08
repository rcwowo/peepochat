import { devLoggedFetch } from "@/lib/dev-logger"

export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000
export const DEFAULT_HELIX_MAX_RETRIES = 2
export const DEFAULT_HELIX_BASE_RETRY_DELAY_MS = 300
export const DEFAULT_HELIX_MAX_RETRY_DELAY_MS = 5_000

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

type AuthInvalidationListener = (accessToken: string) => void

const authInvalidationListeners = new Set<AuthInvalidationListener>()
const notifiedInvalidTokens = new Set<string>()

export function subscribeToTwitchAuthInvalidation(
  listener: AuthInvalidationListener
): () => void {
  authInvalidationListeners.add(listener)
  return () => {
    authInvalidationListeners.delete(listener)
  }
}

export function notifyTwitchAuthInvalidation(accessToken: string): void {
  const token = accessToken.trim()
  if (!token || notifiedInvalidTokens.has(token)) {
    return
  }

  notifiedInvalidTokens.add(token)
  for (const listener of authInvalidationListeners) {
    try {
      listener(token)
    } catch {
      continue
    }
  }
}

export function resetTwitchAuthInvalidation(accessToken?: string): void {
  if (accessToken !== undefined) {
    notifiedInvalidTokens.delete(accessToken.trim())
    return
  }
  notifiedInvalidTokens.clear()
}

export function createRequestSignal(
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  callerSignal?: AbortSignal | null
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!callerSignal) {
    return timeoutSignal
  }
  return AbortSignal.any([callerSignal, timeoutSignal])
}

export type HelixRateLimitInfo = {
  remaining: number | null
  resetAtMs: number | null
  retryAfterMs: number | null
}

export function parseHelixRateLimit(
  response: Response,
  now = Date.now()
): HelixRateLimitInfo {
  const rawRemaining = response.headers.get("Ratelimit-Remaining")
  const parsedRemaining =
    rawRemaining !== null && rawRemaining.trim() !== ""
      ? Number(rawRemaining)
      : Number.NaN
  const remaining =
    Number.isFinite(parsedRemaining) && parsedRemaining >= 0
      ? parsedRemaining
      : null

  const rawReset = response.headers.get("Ratelimit-Reset")
  const parsedReset =
    rawReset !== null && rawReset.trim() !== "" ? Number(rawReset) : Number.NaN
  const resetAtMs =
    Number.isFinite(parsedReset) && parsedReset > 0 ? parsedReset * 1000 : null

  return {
    remaining,
    resetAtMs,
    retryAfterMs: parseRetryAfterMs(response, now, { remaining, resetAtMs }),
  }
}

export function parseRetryAfterMs(
  response: Response,
  now = Date.now(),
  rateLimit?: { remaining: number | null; resetAtMs: number | null }
): number | null {
  const rawRetryAfter = response.headers.get("Retry-After")
  if (rawRetryAfter) {
    const seconds = Number(rawRetryAfter)
    if (Number.isFinite(seconds) && seconds >= 0) {
      return seconds * 1000
    }

    const date = Date.parse(rawRetryAfter)
    if (!Number.isNaN(date)) {
      return Math.max(0, date - now)
    }
  }

  let remaining = rateLimit?.remaining ?? null
  let resetAtMs = rateLimit?.resetAtMs ?? null

  if (!rateLimit) {
    const rawRemaining = response.headers.get("Ratelimit-Remaining")
    if (rawRemaining !== null && rawRemaining.trim() !== "") {
      const parsed = Number(rawRemaining)
      if (Number.isFinite(parsed) && parsed >= 0) {
        remaining = parsed
      }
    }

    const rawReset = response.headers.get("Ratelimit-Reset")
    if (rawReset !== null && rawReset.trim() !== "") {
      const parsed = Number(rawReset)
      if (Number.isFinite(parsed) && parsed > 0) {
        resetAtMs = parsed * 1000
      }
    }
  }

  if (
    resetAtMs !== null &&
    (response.status === 429 || (remaining !== null && remaining <= 0))
  ) {
    return Math.max(0, resetAtMs - now)
  }

  return null
}

export function isIdempotentMethod(method?: string): boolean {
  return IDEMPOTENT_METHODS.has((method ?? "GET").toUpperCase())
}

function extractAccessToken(
  explicitToken: string | undefined,
  headers: HeadersInit | undefined
): string | null {
  if (explicitToken?.trim()) {
    return explicitToken.trim()
  }

  if (!headers) {
    return null
  }

  let authHeader: string | null = null
  if (headers instanceof Headers) {
    authHeader = headers.get("Authorization")
  } else if (Array.isArray(headers)) {
    const entry = headers.find(([key]) => key.toLowerCase() === "authorization")
    authHeader = entry?.[1] ?? null
  } else {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === "authorization") {
        authHeader = value
        break
      }
    }
  }

  if (!authHeader) {
    return null
  }

  const match = /^(?:Bearer|OAuth)\s+(.+)$/i.exec(authHeader.trim())
  return match?.[1]?.trim() ?? null
}

function abortableSleep(
  ms: number,
  signal?: AbortSignal | null
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ??
        new DOMException("The operation was aborted.", "AbortError")
    )
  }

  if (ms <= 0) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer)
      reject(
        signal?.reason ??
          new DOMException("The operation was aborted.", "AbortError")
      )
    }

    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)

    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

export type HelixFetchOptions = RequestInit & {
  timeoutMs?: number
  maxRetries?: number
  baseRetryDelayMs?: number
  maxRetryDelayMs?: number
  retry?: boolean
  label?: string
  accessToken?: string
  notifyAuthInvalidation?: boolean
  sleep?: (ms: number, signal?: AbortSignal | null) => Promise<void>
}

export async function helixFetch(
  input: RequestInfo | URL,
  options: HelixFetchOptions = {}
): Promise<Response> {
  const {
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    maxRetries: maxRetriesOption,
    baseRetryDelayMs = DEFAULT_HELIX_BASE_RETRY_DELAY_MS,
    maxRetryDelayMs = DEFAULT_HELIX_MAX_RETRY_DELAY_MS,
    retry: retryOption,
    label,
    accessToken,
    notifyAuthInvalidation = true,
    sleep = abortableSleep,
    signal: callerSignal,
    ...requestInit
  } = options

  const method = (requestInit.method ?? "GET").toUpperCase()
  const canRetry = retryOption ?? isIdempotentMethod(method)
  const maxRetries = canRetry
    ? Math.max(0, maxRetriesOption ?? DEFAULT_HELIX_MAX_RETRIES)
    : 0
  const token = extractAccessToken(accessToken, requestInit.headers)

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (callerSignal?.aborted) {
      throw (
        callerSignal.reason ??
        new DOMException("The operation was aborted.", "AbortError")
      )
    }

    const attemptSignal = createRequestSignal(timeoutMs, callerSignal)

    try {
      const response = await devLoggedFetch(
        input,
        { ...requestInit, signal: attemptSignal },
        label
      )

      if (response.status === 401) {
        if (notifyAuthInvalidation && token) {
          notifyTwitchAuthInvalidation(token)
        }
        return response
      }

      if (attempt < maxRetries) {
        if (response.status === 429) {
          const retryAfter = parseRetryAfterMs(response)
          if (retryAfter !== null && retryAfter > maxRetryDelayMs) {
            return response
          }

          const delayMs =
            retryAfter !== null
              ? retryAfter
              : Math.min(maxRetryDelayMs, baseRetryDelayMs * 2 ** attempt)
          await sleep(delayMs, callerSignal)
          continue
        }

        if (response.status >= 500 && response.status < 600) {
          const retryAfter = parseRetryAfterMs(response)
          const delayMs =
            retryAfter !== null
              ? Math.min(maxRetryDelayMs, retryAfter)
              : Math.min(maxRetryDelayMs, baseRetryDelayMs * 2 ** attempt)
          await sleep(delayMs, callerSignal)
          continue
        }
      }

      return response
    } catch (error) {
      if (callerSignal?.aborted) {
        throw error
      }

      if (attempt < maxRetries) {
        const delayMs = Math.min(
          maxRetryDelayMs,
          baseRetryDelayMs * 2 ** attempt
        )
        await sleep(delayMs, callerSignal)
        continue
      }

      throw error
    }
  }

  throw new Error("Helix request failed after retries.")
}
