import * as React from "react"
import {
  getOpenHotkeySurface,
  getSearchPrefill,
  isComposerActive,
  matchHotkey,
} from "@/lib/hotkeys/match"
import { useHotkeyRegistry } from "@/hooks/use-hotkey-registry"
import { useToggleDoNotDisturb } from "@/hooks/use-toggle-do-not-disturb"
import { getSidebarEntries } from "@/lib/sidebar/sidebar-entries"
import { resolveCommandPaletteTarget } from "@/lib/command-palette/command-palette"
import { useTtsSession } from "@/lib/tts/tts-context"
import {
  usePeepochatChat,
  usePeepochatLayout,
  usePeepochatPlayer,
  usePeepochatSettings,
} from "@/lib/peepochat/peepochat-context"

function restoreComposerFocus(focusComposer: (() => void) | undefined) {
  if (!focusComposer) {
    return
  }

  window.requestAnimationFrame(() => {
    focusComposer()
  })
}

export function useAppHotkeys({
  enabled,
  settingsOpen,
  addChannelOpen,
  notificationsOpen,
  toggleCommandPalette,
  toggleSettings,
  toggleAddChannel,
  toggleNotifications,
  toggleSidebar,
}: {
  enabled: boolean
  settingsOpen: boolean
  addChannelOpen: boolean
  notificationsOpen: boolean
  toggleCommandPalette: () => void
  toggleSettings: () => void
  toggleAddChannel: () => void
  toggleNotifications: () => void
  toggleSidebar: () => void
}) {
  const {
    getLastFocusedLogin,
    getSearch,
    getTargetPane,
    requestComposerFocus,
  } = useHotkeyRegistry()
  const { setActiveChannel, channels, activeChannelLogin } =
    usePeepochatSettings()
  const {
    sidebarOrder,
    savedSplits,
    channelsInSplits,
    selectSplit,
    visibleChannelLogins,
  } = usePeepochatLayout()
  const { refreshEmotes } = usePeepochatChat()
  const {
    playerMode,
    watchedChannelLogins,
    playerChatLogin,
    playerViewActive,
    selectPlayer,
  } = usePeepochatPlayer()

  const selectSidebarIndex = React.useCallback(
    (index: number) => {
      const playerEntries =
        playerMode !== "multi"
          ? watchedChannelLogins
          : watchedChannelLogins.slice(0, 1)
      if (index < playerEntries.length) {
        const login = playerEntries[index]
        if (playerMode !== "multi") {
          selectPlayer(login)
          return login
        }
        selectPlayer()
        return playerChatLogin ?? login
      }
      index -= playerEntries.length

      const entries = getSidebarEntries(
        sidebarOrder,
        savedSplits,
        channels,
        channelsInSplits
      )
      const entry = entries[index]
      if (!entry) {
        return null
      }

      if (entry.kind === "split") {
        selectSplit(entry.split.id)
        return entry.split.channels[0] ?? null
      }

      setActiveChannel(entry.channel.login)
      return entry.channel.login
    },
    [
      channels,
      channelsInSplits,
      playerChatLogin,
      playerMode,
      savedSplits,
      selectPlayer,
      selectSplit,
      setActiveChannel,
      sidebarOrder,
      watchedChannelLogins,
    ]
  )

  const toggleDoNotDisturb = useToggleDoNotDisturb()
  const { channelLogin: chatvoiceLogin, startTts, stopTts } = useTtsSession()

  const toggleChatvoice = React.useCallback(() => {
    const login = resolveCommandPaletteTarget({
      playerViewActive,
      playerChatLogin,
      lastFocusedLogin: getLastFocusedLogin(),
      activeChannelLogin,
      visibleChannelLogins,
    })
    if (!login) {
      return
    }
    if (chatvoiceLogin === login) {
      stopTts()
      return
    }
    startTts(login)
  }, [
    activeChannelLogin,
    chatvoiceLogin,
    getLastFocusedLogin,
    playerChatLogin,
    playerViewActive,
    startTts,
    stopTts,
    visibleChannelLogins,
  ])

  const reloadEmotes = React.useCallback(() => {
    for (const login of visibleChannelLogins) {
      void refreshEmotes(login)
    }
  }, [refreshEmotes, visibleChannelLogins])

  React.useEffect(() => {
    if (!enabled) {
      return
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const match = matchHotkey(event)
      if (!match) {
        return
      }

      const surface = getOpenHotkeySurface()
      const allowWhenSurface =
        match.binding.action !== "sidebar.select"
          ? match.binding.allowWhenSurface
          : undefined
      if (surface && surface !== allowWhenSurface) {
        if (
          match.action === "command-palette.open" &&
          match.binding.combo.ctrlOrMeta
        ) {
          event.preventDefault()
        }
        return
      }

      event.preventDefault()
      event.stopPropagation()

      const composerWasFocused = isComposerActive()
      const targetPane = getTargetPane()

      switch (match.action) {
        case "command-palette.open":
          toggleCommandPalette()
          return
        case "search.open": {
          const search = getSearch()
          if (!search) {
            return
          }
          if (search.isOpen()) {
            search.close()
            restoreComposerFocus(targetPane?.focusComposer)
            return
          }
          search.open(getSearchPrefill())
          return
        }
        case "sidebar.select": {
          if (match.index === undefined) {
            return
          }
          const login = selectSidebarIndex(match.index)
          if (!login || !composerWasFocused) {
            return
          }
          requestComposerFocus(login)
          return
        }
        case "channel.add":
          if (addChannelOpen) {
            toggleAddChannel()
            restoreComposerFocus(targetPane?.focusComposer)
            return
          }
          toggleAddChannel()
          return
        case "notifications.open":
          if (notificationsOpen) {
            toggleNotifications()
            restoreComposerFocus(targetPane?.focusComposer)
            return
          }
          toggleNotifications()
          return
        case "dnd.toggle":
          toggleDoNotDisturb()
          if (composerWasFocused) {
            restoreComposerFocus(targetPane?.focusComposer)
          }
          return
        case "settings.open":
          if (settingsOpen) {
            toggleSettings()
            restoreComposerFocus(targetPane?.focusComposer)
            return
          }
          toggleSettings()
          return
        case "sidebar.toggle":
          toggleSidebar()
          if (composerWasFocused) {
            restoreComposerFocus(targetPane?.focusComposer)
          }
          return
        case "emote-picker.open": {
          const opened = targetPane?.toggleEmotePicker()
          if (opened === false) {
            restoreComposerFocus(targetPane?.focusComposer)
          }
          return
        }
        case "viewer-list.open": {
          const opened = targetPane?.toggleViewerList()
          if (opened === false) {
            restoreComposerFocus(targetPane?.focusComposer)
          }
          return
        }
        case "chatvoice.toggle":
          toggleChatvoice()
          if (composerWasFocused) {
            restoreComposerFocus(targetPane?.focusComposer)
          }
          return
        case "emotes.reload":
          reloadEmotes()
          if (composerWasFocused) {
            restoreComposerFocus(targetPane?.focusComposer)
          }
          return
        case "composer.focus": {
          if (playerViewActive && playerChatLogin) {
            requestComposerFocus(playerChatLogin)
            return
          }
          const login = getLastFocusedLogin()
          if (login) {
            setActiveChannel(login)
            requestComposerFocus(login)
            return
          }
          restoreComposerFocus(targetPane?.focusComposer)
          return
        }
      }
    }

    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [
    addChannelOpen,
    enabled,
    getLastFocusedLogin,
    getSearch,
    getTargetPane,
    playerChatLogin,
    playerViewActive,
    requestComposerFocus,
    setActiveChannel,
    notificationsOpen,
    reloadEmotes,
    selectSidebarIndex,
    settingsOpen,
    toggleAddChannel,
    toggleChatvoice,
    toggleCommandPalette,
    toggleDoNotDisturb,
    toggleNotifications,
    toggleSettings,
    toggleSidebar,
  ])
}
