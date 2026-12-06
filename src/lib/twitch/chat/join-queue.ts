export const DEFAULT_JOIN_BUCKET_CAPACITY = 15
export const DEFAULT_JOIN_BUCKET_WINDOW_MS = 10_000

export type IrcJoinQueueOptions = {
  capacity?: number
  windowMs?: number
  now?: () => number
  onDispatch: (channel: string) => void
}

export class IrcJoinQueue {
  private readonly capacity: number
  private readonly windowMs: number
  private readonly now: () => number
  private readonly onDispatch: (channel: string) => void
  private readonly queue: string[] = []
  private readonly queuedSet = new Set<string>()
  private readonly sentTimestamps: number[] = []
  private drainTimer: ReturnType<typeof setTimeout> | null = null

  constructor(options: IrcJoinQueueOptions) {
    this.capacity = Math.max(
      1,
      options.capacity ?? DEFAULT_JOIN_BUCKET_CAPACITY
    )
    this.windowMs = Math.max(
      1,
      options.windowMs ?? DEFAULT_JOIN_BUCKET_WINDOW_MS
    )
    this.now = options.now ?? (() => Date.now())
    this.onDispatch = options.onDispatch
  }

  get size(): number {
    return this.queue.length
  }

  has(channel: string): boolean {
    return this.queuedSet.has(channel)
  }

  queuedChannels(): string[] {
    return [...this.queue]
  }

  enqueue(channel: string) {
    if (this.queuedSet.has(channel)) {
      return
    }
    this.queuedSet.add(channel)
    this.queue.push(channel)
    this.drain()
  }

  remove(channel: string): boolean {
    if (!this.queuedSet.delete(channel)) {
      return false
    }
    const index = this.queue.indexOf(channel)
    if (index !== -1) {
      this.queue.splice(index, 1)
    }
    if (this.queue.length === 0) {
      this.clearTimer()
    }
    return true
  }

  clear(options?: { resetTokens?: boolean }) {
    this.queue.length = 0
    this.queuedSet.clear()
    this.clearTimer()
    if (options?.resetTokens) {
      this.sentTimestamps.length = 0
    }
  }

  drain() {
    this.clearTimer()
    this.pruneExpiredTimestamps()

    while (
      this.queue.length > 0 &&
      this.sentTimestamps.length < this.capacity
    ) {
      const channel = this.queue.shift()!
      this.queuedSet.delete(channel)
      this.sentTimestamps.push(this.now())
      this.onDispatch(channel)
      this.pruneExpiredTimestamps()
    }

    if (this.queue.length > 0 && this.sentTimestamps.length > 0) {
      const waitMs = Math.max(
        1,
        this.sentTimestamps[0] + this.windowMs - this.now()
      )
      this.drainTimer = setTimeout(() => {
        this.drainTimer = null
        this.drain()
      }, waitMs)
    }
  }

  private pruneExpiredTimestamps() {
    const cutoff = this.now() - this.windowMs
    while (this.sentTimestamps.length > 0 && this.sentTimestamps[0] <= cutoff) {
      this.sentTimestamps.shift()
    }
  }

  private clearTimer() {
    if (this.drainTimer) {
      clearTimeout(this.drainTimer)
      this.drainTimer = null
    }
  }
}
