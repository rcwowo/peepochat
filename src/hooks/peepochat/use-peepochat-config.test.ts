import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  setSystemTime,
  spyOn,
  test,
} from "bun:test"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { toast } from "sonner"

import { usePeepochatConfig } from "@/hooks/peepochat/use-peepochat-config"
import {
  PEEPOCHAT_STORAGE_KEY,
  createDefaultConfig,
  loadConfig,
  saveConfig,
  type AppConfig,
} from "@/lib/peepochat/peepochat-config"

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe("usePeepochatConfig", () => {
  const originalRequestIdleCallback = (
    window as typeof window & { requestIdleCallback?: unknown }
  ).requestIdleCallback

  beforeEach(() => {
    window.localStorage.clear()
    setSystemTime(new Date("2026-06-01T12:00:00.000Z"))
  })

  afterEach(() => {
    mock.restore()
    setSystemTime()
    document.body.innerHTML = ""
    if (originalRequestIdleCallback !== undefined) {
      ;(
        window as typeof window & { requestIdleCallback?: unknown }
      ).requestIdleCallback = originalRequestIdleCallback
    }
  })

  test("keeps config dirty after a failed write, notifies via toast, and retries on next change", async () => {
    const errorToastSpy = spyOn(toast, "error").mockImplementation(() => "")
    const dismissToastSpy = spyOn(toast, "dismiss").mockImplementation(() => "")

    const realStorage = window.localStorage
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      window,
      "localStorage"
    )
    let failWrites = true
    const wrappedStorage: Storage = {
      get length() {
        return realStorage.length
      },
      clear: () => realStorage.clear(),
      getItem: (key) => realStorage.getItem(key),
      key: (index) => realStorage.key(index),
      removeItem: (key) => realStorage.removeItem(key),
      setItem: (key, value) => {
        if (failWrites && key === PEEPOCHAT_STORAGE_KEY) {
          throw new DOMException("Quota exceeded", "QuotaExceededError")
        }
        realStorage.setItem(key, value)
      },
    }
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get: () => wrappedStorage,
    })

    let latest: ReturnType<typeof usePeepochatConfig> | null = null
    function Probe() {
      latest = usePeepochatConfig()
      return null
    }

    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      React.act(() => {
        root.render(React.createElement(Probe))
      })

      React.act(() => {
        latest!.updateConfig((current) => ({
          ...current,
          chat: { ...current.chat, fontSizePx: 19 },
        }))
      })

      await wait(30)

      expect(errorToastSpy).toHaveBeenCalledTimes(1)
      expect(window.localStorage.getItem(PEEPOCHAT_STORAGE_KEY)).toBeNull()

      failWrites = false
      React.act(() => {
        latest!.updateConfig((current) => ({
          ...current,
          chat: { ...current.chat, fontSizePx: 21 },
        }))
      })

      await wait(30)

      expect(loadConfig().chat.fontSizePx).toBe(21)
      expect(dismissToastSpy).toHaveBeenCalled()
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, "localStorage", originalDescriptor)
      } else {
        delete (window as { localStorage?: Storage }).localStorage
      }
      React.act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  test("reconciles newer config written by another tab via storage event and ignores older ones", async () => {
    const initial: AppConfig = {
      ...createDefaultConfig(),
      chat: { ...createDefaultConfig().chat, fontSizePx: 15 },
    }
    saveConfig(initial)

    let latest: ReturnType<typeof usePeepochatConfig> | null = null
    function Probe() {
      latest = usePeepochatConfig()
      return null
    }

    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      React.act(() => {
        root.render(React.createElement(Probe))
      })
      expect(latest!.config.chat.fontSizePx).toBe(15)

      const newerConfig: AppConfig = {
        ...initial,
        updatedAt: "2026-06-01T12:05:00.000Z",
        chat: { ...initial.chat, fontSizePx: 22 },
      }
      const newerRaw = JSON.stringify(newerConfig)
      window.localStorage.setItem(PEEPOCHAT_STORAGE_KEY, newerRaw)

      React.act(() => {
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: PEEPOCHAT_STORAGE_KEY,
            newValue: newerRaw,
          })
        )
      })

      expect(latest!.config.chat.fontSizePx).toBe(22)

      const olderConfig: AppConfig = {
        ...initial,
        updatedAt: "2026-06-01T11:55:00.000Z",
        chat: { ...initial.chat, fontSizePx: 12 },
      }
      React.act(() => {
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: PEEPOCHAT_STORAGE_KEY,
            newValue: JSON.stringify(olderConfig),
          })
        )
      })

      expect(latest!.config.chat.fontSizePx).toBe(22)
    } finally {
      React.act(() => {
        root.unmount()
      })
      container.remove()
    }
  })
})
