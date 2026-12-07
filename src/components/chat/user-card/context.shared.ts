import * as React from "react"

import type { UserCardTarget } from "@/lib/chat/user-card/user-card"

export type UserCardContextValue = {
  openUserCard: (target: UserCardTarget, triggerEl: HTMLElement | null) => void
  closeUserCard: () => void
  toggleUserCard: (
    target: UserCardTarget,
    triggerEl: HTMLElement | null
  ) => void
  isUserCardOpenFor: (target: UserCardTarget) => boolean
  subscribeToTargetOpen: (
    target: UserCardTarget,
    listener: () => void
  ) => () => void
}

export const UserCardContext = React.createContext<UserCardContextValue | null>(
  null
)
