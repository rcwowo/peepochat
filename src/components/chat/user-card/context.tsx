import * as React from "react"
import { createPortal } from "react-dom"

import { UserCardPanel } from "@/components/chat/user-card/panel"
import {
  UserCardContext,
  type UserCardContextValue,
} from "@/components/chat/user-card/context.shared"
import { useUserCard } from "@/hooks/chat-ui/use-user-card"
import type { UserCardTarget } from "@/lib/chat/user-card/user-card"
import type { TwitchSelfChatState } from "@/lib/twitch/chat/types"
import { userCardTargetKey } from "@/lib/chat/user-card/user-card"
import { normalizeChannelLogin } from "@/lib/twitch/channel/channel"
import type {
  MessageTimestampFormat,
  TwitchAccount,
  UserCardConfig,
} from "@/lib/peepochat/peepochat-config"
import type { TwitchChatMessage } from "@/lib/twitch/chat/chat"
import { HotkeyRegistryContext } from "@/lib/hotkeys/hotkey-registry.shared"
import { canRestoreComposerFocus } from "@/lib/hotkeys/match"

const USER_CARD_WIDTH_PX = 352
const USER_CARD_HEIGHT_PX = 544
const USER_CARD_VIEWPORT_MARGIN_PX = 8

function isUserCardOverlayTarget(target: Node): boolean {
  if (!(target instanceof Element)) {
    return false
  }

  return Boolean(
    target.closest(
      '[data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"], [data-radix-popper-content-wrapper]'
    )
  )
}

function isPointerInsidePanel(
  event: PointerEvent,
  panel: HTMLDivElement
): boolean {
  if (panel.contains(event.target as Node)) {
    return true
  }

  const rect = panel.getBoundingClientRect()
  return (
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom
  )
}

function computeAnchorPosition(rect: DOMRect | null): {
  left: number
  top: number
} {
  const margin = USER_CARD_VIEWPORT_MARGIN_PX

  if (rect) {
    const preferredLeft = rect.right + margin
    const left =
      preferredLeft + USER_CARD_WIDTH_PX <= window.innerWidth - margin
        ? preferredLeft
        : rect.left - USER_CARD_WIDTH_PX - margin

    return {
      left: Math.max(
        margin,
        Math.min(left, window.innerWidth - USER_CARD_WIDTH_PX - margin)
      ),
      top: Math.max(
        margin,
        Math.min(rect.top, window.innerHeight - USER_CARD_HEIGHT_PX - margin)
      ),
    }
  }

  return {
    left: Math.max(margin, (window.innerWidth - USER_CARD_WIDTH_PX) / 2),
    top: Math.max(margin, (window.innerHeight - USER_CARD_HEIGHT_PX) / 2),
  }
}

function userCardFullKey(target: UserCardTarget): string {
  return `${userCardTargetKey(target)}\0${normalizeChannelLogin(target.channelLogin ?? "")}`
}

export function UserCardProvider({
  account,
  channelLogin,
  channelRoomId,
  selfChatState,
  loginWithTwitch,
  getRecentMessages,
  timestampFormat,
  sections,
  isUserBlocked,
  blockUser,
  unblockUser,
  getChannelRoomId,
  getChannelSelfChatState,
  children,
}: {
  account: TwitchAccount | null
  channelLogin: string
  channelRoomId: string | null
  selfChatState: TwitchSelfChatState | null
  loginWithTwitch: () => void
  getRecentMessages: (target: UserCardTarget) => TwitchChatMessage[]
  timestampFormat: MessageTimestampFormat
  sections: UserCardConfig
  isUserBlocked: (userId?: string | null, login?: string | null) => boolean
  blockUser: (userId: string, login: string) => Promise<void>
  unblockUser: (userId: string, login?: string) => Promise<void>
  getChannelRoomId?: (login: string) => string | null
  getChannelSelfChatState?: (login: string) => TwitchSelfChatState | null
  children: React.ReactNode
}) {
  const [activeTarget, setActiveTarget] = React.useState<UserCardTarget | null>(
    null
  )
  const [open, setOpen] = React.useState(false)
  const [dragOffset, setDragOffset] = React.useState({ x: 0, y: 0 })
  const [anchorPosition, setAnchorPosition] = React.useState<{
    left: number
    top: number
  } | null>(null)
  const activeTriggerRef = React.useRef<HTMLElement | null>(null)
  const panelRef = React.useRef<HTMLDivElement>(null)
  const actionsMenuOpenRef = React.useRef(false)
  const activeKeyRef = React.useRef<string | null>(null)
  const keySubscribersRef = React.useRef<Map<string, Set<() => void>> | null>(
    null
  )
  const hotkeys = React.useContext(HotkeyRegistryContext)

  const notifyKey = React.useCallback((key: string | null) => {
    if (!key) {
      return
    }
    const listeners = keySubscribersRef.current?.get(key)
    if (!listeners) {
      return
    }
    for (const listener of listeners) {
      listener()
    }
  }, [])

  const setActiveOpenKey = React.useCallback(
    (nextKey: string | null) => {
      const previousKey = activeKeyRef.current
      if (previousKey === nextKey) {
        return
      }
      activeKeyRef.current = nextKey
      notifyKey(previousKey)
      notifyKey(nextKey)
    },
    [notifyKey]
  )

  const resolvedChannelLogin = activeTarget?.channelLogin
    ? normalizeChannelLogin(activeTarget.channelLogin)
    : channelLogin
  const resolvedChannelRoomId = getChannelRoomId
    ? getChannelRoomId(resolvedChannelLogin)
    : channelRoomId
  const resolvedSelfChatState = getChannelSelfChatState
    ? getChannelSelfChatState(resolvedChannelLogin)
    : selfChatState

  const card = useUserCard({
    open,
    account,
    target: activeTarget ?? {
      userId: null,
      userName: "",
      displayName: "",
      color: null,
      flags: {
        isBroadcaster: false,
        isModerator: false,
        isSubscriber: false,
        isVip: false,
        isFirst: false,
        isAction: false,
      },
    },
    channelRoomId: resolvedChannelRoomId,
    channelLogin: resolvedChannelLogin,
    selfChatState: resolvedSelfChatState,
  })

  const resetUserCardState = React.useCallback(() => {
    setActiveOpenKey(null)
    setDragOffset({ x: 0, y: 0 })
    setAnchorPosition(null)
    setActiveTarget(null)
    activeTriggerRef.current = null
  }, [setActiveOpenKey])

  const closeUserCard = React.useCallback(() => {
    setActiveOpenKey(null)
    setOpen(false)
    resetUserCardState()
  }, [resetUserCardState, setActiveOpenKey])

  const openUserCard = React.useCallback(
    (target: UserCardTarget, triggerEl: HTMLElement | null) => {
      const rect = triggerEl?.getBoundingClientRect() ?? null
      setActiveOpenKey(userCardFullKey(target))
      setActiveTarget(target)
      activeTriggerRef.current = triggerEl
      setAnchorPosition(computeAnchorPosition(rect))
      setDragOffset({ x: 0, y: 0 })
      setOpen(true)
    },
    [setActiveOpenKey]
  )

  const isUserCardOpenFor = React.useCallback((target: UserCardTarget) => {
    return activeKeyRef.current === userCardFullKey(target)
  }, [])

  const subscribeToTargetOpen = React.useCallback(
    (target: UserCardTarget, listener: () => void) => {
      const key = userCardFullKey(target)
      if (!keySubscribersRef.current) {
        keySubscribersRef.current = new Map()
      }
      const subscribers = keySubscribersRef.current
      let set = subscribers.get(key)
      if (!set) {
        set = new Set()
        subscribers.set(key, set)
      }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0) {
          subscribers.delete(key)
        }
      }
    },
    []
  )

  const toggleUserCard = React.useCallback(
    (target: UserCardTarget, triggerEl: HTMLElement | null) => {
      if (isUserCardOpenFor(target)) {
        closeUserCard()
        return
      }
      openUserCard(target, triggerEl)
    },
    [closeUserCard, isUserCardOpenFor, openUserCard]
  )

  const handleDragStart = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return
      }

      event.preventDefault()
      const startX = event.clientX
      const startY = event.clientY
      const startOffset = dragOffset

      const handlePointerMove = (moveEvent: PointerEvent) => {
        setDragOffset({
          x: startOffset.x + moveEvent.clientX - startX,
          y: startOffset.y + moveEvent.clientY - startY,
        })
      }

      const handlePointerUp = () => {
        window.removeEventListener("pointermove", handlePointerMove)
        window.removeEventListener("pointerup", handlePointerUp)
      }

      window.addEventListener("pointermove", handlePointerMove)
      window.addEventListener("pointerup", handlePointerUp, { once: true })
    },
    [dragOffset]
  )

  const onCloseUserCard = React.useEffectEvent(closeUserCard)

  React.useEffect(() => {
    if (!open) {
      return
    }

    const handlePointerDown = (event: PointerEvent) => {
      const targetNode = event.target as Node
      if (activeTriggerRef.current?.contains(targetNode)) {
        return
      }
      if (isUserCardOverlayTarget(targetNode)) {
        return
      }
      if (panelRef.current && isPointerInsidePanel(event, panelRef.current)) {
        return
      }
      onCloseUserCard()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (actionsMenuOpenRef.current) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        onCloseUserCard()
        if (canRestoreComposerFocus()) {
          hotkeys?.restoreLastComposerFocus()
        }
      }
    }

    window.addEventListener("pointerdown", handlePointerDown, true)
    window.addEventListener("keydown", handleKeyDown, true)
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true)
      window.removeEventListener("keydown", handleKeyDown, true)
    }
  }, [hotkeys, open])

  const searchUser = React.useMemo(() => {
    if (!hotkeys) {
      return undefined
    }
    return (channelLogin: string, login: string) => {
      const search = hotkeys.getSearch()
      const fromLogin = normalizeChannelLogin(login)
      if (!search || !fromLogin) {
        return
      }
      const inLogin = normalizeChannelLogin(channelLogin)
      closeUserCard()
      search.openWithFilters([
        ...(inLogin
          ? [{ key: "in" as const, value: inLogin, negated: false }]
          : []),
        { key: "from", value: fromLogin, negated: false },
      ])
    }
  }, [closeUserCard, hotkeys])

  const contextValue = React.useMemo<UserCardContextValue>(
    () => ({
      openUserCard,
      closeUserCard,
      toggleUserCard,
      isUserCardOpenFor,
      subscribeToTargetOpen,
    }),
    [
      closeUserCard,
      isUserCardOpenFor,
      openUserCard,
      subscribeToTargetOpen,
      toggleUserCard,
    ]
  )

  return (
    <UserCardContext.Provider value={contextValue}>
      {children}
      {open && activeTarget && anchorPosition
        ? createPortal(
            <UserCardPanel
              target={activeTarget}
              card={card}
              account={account}
              channelLogin={resolvedChannelLogin}
              channelRoomId={resolvedChannelRoomId}
              selfChatState={resolvedSelfChatState}
              recentMessages={
                sections.recentMessagesEnabled
                  ? getRecentMessages(activeTarget)
                  : []
              }
              timestampFormat={timestampFormat}
              sections={sections}
              loginWithTwitch={loginWithTwitch}
              isUserBlocked={isUserBlocked}
              blockUser={blockUser}
              unblockUser={unblockUser}
              anchorPosition={anchorPosition}
              dragOffset={dragOffset}
              panelRef={panelRef}
              actionsMenuOpenRef={actionsMenuOpenRef}
              onClose={closeUserCard}
              onSearchUser={searchUser}
              onDragStart={handleDragStart}
            />,
            document.body
          )
        : null}
    </UserCardContext.Provider>
  )
}
