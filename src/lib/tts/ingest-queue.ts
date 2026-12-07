import type { TtsQueueMode } from "@/lib/tts/tts-config"

export const MAX_BIG_CHAT_PENDING_INGEST = 4
export const MAX_SMALL_CHAT_PENDING_INGEST = 32
const MAX_PENDING_COMMANDS = 16

type PendingEntry<T> = {
  item: T
  isCommand: boolean
}

export class TtsIngestQueue<T> {
  private pending: PendingEntry<T>[] = []
  private draining = false
  private readonly processItem: (item: T) => Promise<void>
  private readonly onError?: (error: unknown) => void

  constructor(
    processItem: (item: T) => Promise<void>,
    onError?: (error: unknown) => void
  ) {
    this.processItem = processItem
    this.onError = onError
  }

  get size(): number {
    return this.pending.length
  }

  enqueue(
    item: T,
    options: {
      isCommand: boolean
      mode: TtsQueueMode
      maxPending: number
    }
  ): boolean {
    if (options.isCommand) {
      let commandCount = 0
      for (const entry of this.pending) {
        if (entry.isCommand) {
          commandCount += 1
        }
      }
      if (commandCount >= MAX_PENDING_COMMANDS) {
        const oldestCommandIndex = this.pending.findIndex(
          (entry) => entry.isCommand
        )
        if (oldestCommandIndex !== -1) {
          this.pending.splice(oldestCommandIndex, 1)
        }
      }
      this.pending.push({ item, isCommand: true })
      this.kick()
      return true
    }

    const limit = Math.max(1, options.maxPending)
    let regularCount = 0
    for (const entry of this.pending) {
      if (!entry.isCommand) {
        regularCount += 1
      }
    }

    if (regularCount >= limit) {
      if (options.mode === "small-chat") {
        return false
      }

      const toDrop = regularCount - limit + 1
      let dropped = 0
      this.pending = this.pending.filter((entry) => {
        if (!entry.isCommand && dropped < toDrop) {
          dropped += 1
          return false
        }
        return true
      })
    }

    this.pending.push({ item, isCommand: false })
    this.kick()
    return true
  }

  clear() {
    this.pending = []
  }

  private kick() {
    if (this.draining) {
      return
    }
    this.draining = true
    void this.drain()
  }

  private async drain() {
    try {
      while (this.pending.length > 0) {
        const next = this.pending.shift()!
        try {
          await this.processItem(next.item)
        } catch (error) {
          this.onError?.(error)
        }
      }
    } finally {
      this.draining = false
      if (this.pending.length > 0) {
        this.kick()
      }
    }
  }
}
