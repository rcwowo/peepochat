import * as React from "react"

import { usePeepochatChatStore } from "@/lib/peepochat/peepochat-context"

export function useNicknameForLogin(
  userName: string | null | undefined
): string | null {
  const { subscribeToNickname, getNickname } = usePeepochatChatStore()
  const normalized = userName?.trim().toLowerCase() ?? ""

  const subscribe = React.useCallback(
    (onStoreChange: () => void) =>
      subscribeToNickname(normalized, onStoreChange),
    [normalized, subscribeToNickname]
  )
  const getSnapshot = React.useCallback(
    () => getNickname(normalized),
    [getNickname, normalized]
  )

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
