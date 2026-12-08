export function computeReconnectDelayMs({
  attempt,
  minMs,
  maxMs,
  jitterRatio = 0.25,
  maxExponent = 6,
  random = Math.random,
}: {
  attempt: number
  minMs: number
  maxMs: number
  jitterRatio?: number
  maxExponent?: number
  random?: () => number
}): number {
  const exponent = Math.max(0, Math.min(attempt, maxExponent))
  const base = Math.min(maxMs, minMs * 2 ** exponent)
  const clampedRandom = Math.max(0, Math.min(1, random()))
  const jitter = Math.floor(base * jitterRatio * clampedRandom)
  return Math.min(maxMs, base + jitter)
}
