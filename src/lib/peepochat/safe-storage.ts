export type SafeStorageReadResult = {
  ok: boolean
  value: string | null
}

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) {
    return storage
  }
  if (typeof window === "undefined") {
    return null
  }
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export const safeStorage = {
  get(key: string, storage?: Storage | null): SafeStorageReadResult {
    const target = resolveStorage(storage)
    if (!target) {
      return { ok: false, value: null }
    }
    try {
      return { ok: true, value: target.getItem(key) }
    } catch {
      return { ok: false, value: null }
    }
  },

  set(key: string, value: string, storage?: Storage | null): boolean {
    const target = resolveStorage(storage)
    if (!target) {
      return false
    }
    try {
      target.setItem(key, value)
      return true
    } catch {
      return false
    }
  },

  remove(key: string, storage?: Storage | null): boolean {
    const target = resolveStorage(storage)
    if (!target) {
      return false
    }
    try {
      target.removeItem(key)
      return true
    } catch {
      return false
    }
  },

  keys(prefix?: string, storage?: Storage | null): string[] {
    const target = resolveStorage(storage)
    if (!target) {
      return []
    }
    try {
      const result: string[] = []
      for (let index = 0; index < target.length; index += 1) {
        const key = target.key(index)
        if (key !== null && (!prefix || key.startsWith(prefix))) {
          result.push(key)
        }
      }
      return result
    } catch {
      return []
    }
  },
}
