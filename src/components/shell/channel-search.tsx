import * as React from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { SearchIcon, XIcon } from "lucide-react"

import { ChatHoverTooltipProvider } from "@/components/chat/message/hover-tooltip"
import { ChatMessageRow } from "@/components/chat/message/row"
import { ChatSystemMessage } from "@/components/chat/message/system-message"
import { EmoteCardProvider } from "@/components/chat/emote-card/context"
import { UserCardProvider } from "@/components/chat/user-card/context"
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
} from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useChatFontFamily } from "@/hooks/chat-ui/use-chat-font"
import { useWatchedChannel } from "@/hooks/player/use-watched-channel"
import { createNicknameByLoginMap } from "@/lib/chat/nicknames"
import { requestChatMessageJump } from "@/lib/chat/threads/message-jump"
import { getChatPresentationStyle } from "@/lib/chat/presentation/presentation-style"
import { mergeComposerEmoteCatalogs } from "@/lib/chat/emotes/catalog"
import {
  updateMergedRecentUserMessageBuckets,
  type RecentUserMessageBucketCache,
} from "@/lib/chat/threads/recent-user-messages"
import type { UserCardTarget } from "@/lib/chat/user-card/user-card"
import {
  CHAT_SEARCH_NEGATION_PREFIX,
  collectRecentSearchUsernames,
  createChatSearchResultsCache,
  formatChatSearchFilter,
  getChatSearchSuggestions,
  getChatSearchTokenAtCursor,
  isChatSearchQueryActive,
  parseChatSearchQuery,
  replaceChatSearchToken,
  resolveSearchChannelLogins,
  serializeChatSearchQuery,
  splitCommittedSearchQuery,
  updateChatSearchResults,
  type ChatSearchCommittedFilter,
  type ChatSearchResult,
  type ChatSearchSuggestion,
  type ChatSearchUsername,
} from "@/lib/search/chat-search"
import { messageHasChatGifs } from "@/lib/twitch/chat/chat"
import { useHotkeyRegistry } from "@/hooks/use-hotkey-registry"
import { shouldPreventSearchDismiss } from "@/lib/search/search-portaled-layers"
import { normalizeChannelLogin } from "@/lib/twitch/channel/channel"
import type { TwitchTimelineItem } from "@/lib/twitch/chat/types"
import {
  usePeepochatChat,
  usePeepochatLayout,
  usePeepochatPlayer,
  usePeepochatSettings,
} from "@/lib/peepochat/peepochat-context"
import { cn } from "@/lib/utils"
import { AltHint } from "@/components/ui/alt-hint"
import { getAltHintKey } from "@/lib/hotkeys/alt-hints"

const EMPTY_TIMELINES: TwitchTimelineItem[][] = []
const EMPTY_SEARCH_USERNAMES: ChatSearchUsername[] = []
const MAX_SCOPE_AVATARS = 4
const MAX_SCOPE_TOOLTIP_CHANNELS = 8
const SEARCH_RESULTS_PADDING_START_PX = 16

type SearchJumpTarget = {
  channel: string | null
  id: string
}

type FilterChipFocusTarget =
  { kind: "chip"; index: number } | { kind: "input"; cursor: "start" | "end" }

type SearchScopeChannel = {
  login: string
  displayName: string
  profileImageUrl?: string
}

function useSearchTimelines(logins: string[], enabled: boolean) {
  const { subscribeToRoom, getTimeline } = usePeepochatChat()
  const loginsKey = logins.join("\0")
  const cacheRef = React.useRef<{
    key: string
    timelines: TwitchTimelineItem[][]
  } | null>(null)

  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
      const currentLogins = loginsKey === "" ? [] : loginsKey.split("\0")
      if (!enabled || currentLogins.length === 0) {
        return () => {}
      }

      const unsubscribes = currentLogins.map((login) =>
        subscribeToRoom(login, onStoreChange)
      )
      return () => {
        for (const unsubscribe of unsubscribes) {
          unsubscribe()
        }
      }
    },
    [enabled, loginsKey, subscribeToRoom]
  )

  const getSnapshot = React.useCallback(() => {
    if (loginsKey === "") {
      return EMPTY_TIMELINES
    }

    const currentLogins = loginsKey.split("\0")
    const timelines = currentLogins.map((login) => getTimeline(login))
    const cached = cacheRef.current
    if (
      cached &&
      cached.key === loginsKey &&
      cached.timelines.length === timelines.length &&
      cached.timelines.every((timeline, index) => timeline === timelines[index])
    ) {
      return cached.timelines
    }

    cacheRef.current = { key: loginsKey, timelines }
    return timelines
  }, [getTimeline, loginsKey])

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function SearchSuggestions({
  suggestions,
  activeIndex,
  onSelect,
}: {
  suggestions: ChatSearchSuggestion[]
  activeIndex: number
  onSelect: (suggestion: ChatSearchSuggestion) => void
}) {
  const listRef = React.useRef<HTMLUListElement>(null)

  React.useLayoutEffect(() => {
    const activeItem = listRef.current?.children.item(
      activeIndex
    ) as HTMLElement | null
    activeItem?.scrollIntoView({ block: "nearest" })
  }, [activeIndex])

  if (suggestions.length === 0) {
    return null
  }

  return (
    <div className="absolute inset-x-4 top-full z-20 -mt-1.5 animate-in overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-lg ring-1 ring-foreground/10 duration-100 fade-in-0 zoom-in-95">
      <ul
        ref={listRef}
        className="max-h-64 overflow-y-auto overscroll-contain p-1"
        role="listbox"
        aria-label="Search filters"
      >
        {suggestions.map((suggestion, index) => (
          <li key={suggestion.id}>
            <button
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              className={cn(
                "flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm",
                index === activeIndex
                  ? "bg-accent text-accent-foreground"
                  : "hover:bg-muted"
              )}
              onMouseDown={(event) => {
                event.preventDefault()
                onSelect(suggestion)
              }}
            >
              <span className="shrink-0 font-mono text-xs font-medium">
                {suggestion.label}
              </span>
              <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
                {suggestion.description}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-3 border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
        <span>
          <kbd className="font-sans">↑↓</kbd> to navigate
        </span>
        <span>
          <kbd className="font-sans">Tab</kbd> or{" "}
          <kbd className="font-sans">Enter</kbd> to select
        </span>
        <span>
          <kbd className="font-sans">Esc</kbd> to dismiss
        </span>
      </div>
    </div>
  )
}

function SearchScopeAvatarImage({
  login,
  profileImageUrl,
}: {
  login: string
  profileImageUrl?: string
}) {
  return (
    <Avatar size="sm">
      {profileImageUrl ? (
        <AvatarImage src={profileImageUrl} alt="" draggable={false} />
      ) : null}
      <AvatarFallback className="bg-primary/15 text-[10px] font-semibold text-primary uppercase">
        {login.slice(0, 2)}
      </AvatarFallback>
    </Avatar>
  )
}

function WatchedSearchScopeAvatar({ login }: { login: string }) {
  const { profileImageUrl } = useWatchedChannel(login)
  return (
    <SearchScopeAvatarImage login={login} profileImageUrl={profileImageUrl} />
  )
}

function SearchScopeAvatar({ channel }: { channel: SearchScopeChannel }) {
  if (channel.profileImageUrl) {
    return (
      <SearchScopeAvatarImage
        login={channel.login}
        profileImageUrl={channel.profileImageUrl}
      />
    )
  }

  return <WatchedSearchScopeAvatar login={channel.login} />
}

function SearchScope({
  channels,
  emptyLabel,
  description,
}: {
  channels: SearchScopeChannel[]
  emptyLabel: string | null
  description: string
}) {
  const visibleChannels = channels.slice(0, MAX_SCOPE_AVATARS)
  const hiddenCount = channels.length - visibleChannels.length

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className="flex min-w-0 shrink-0 items-center rounded-md px-1 py-1"
          tabIndex={0}
          aria-label={description}
        >
          {visibleChannels.length > 0 ? (
            <AvatarGroup className="shrink-0 -space-x-1.5">
              {visibleChannels.map((channel) => (
                <SearchScopeAvatar key={channel.login} channel={channel} />
              ))}
              {hiddenCount > 0 ? (
                <AvatarGroupCount className="size-6 text-[10px] font-medium">
                  +{hiddenCount}
                </AvatarGroupCount>
              ) : null}
            </AvatarGroup>
          ) : (
            <span className="truncate text-xs text-muted-foreground">
              {emptyLabel}
            </span>
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent>{description}</TooltipContent>
    </Tooltip>
  )
}

function SearchResultsList({
  results,
  showChannelLabels,
  channelLabels,
  scrollKey,
  onJumpToMessage,
}: {
  results: ChatSearchResult[]
  showChannelLabels: boolean
  channelLabels: Map<string, string>
  scrollKey: string
  onJumpToMessage: (message: SearchJumpTarget) => void
}) {
  const parentRef = React.useRef<HTMLDivElement>(null)
  const {
    getRoomId,
    getSelfChatState,
    getBadgeCatalog,
    getMemberBadge,
    hasBadgeSupport,
  } = usePeepochatChat()
  const { account, config } = usePeepochatSettings()
  const timestampFormat = config.chat.messageTimestampFormat
  const messageQuickActions = config.chat.messageQuickActions
  const deletedMessagesBehavior = config.chat.deletedMessagesBehavior
  const gifMessageAppearance = config.chat.gifMessageAppearance
  const showTwitchBadges = config.chat.badges.twitchEnabled
  const showMemberBadges = config.chat.badges.owoMemberEnabled

  /* React will skip memoizing this hook because of the useVirtualizer hook */
  /* eslint-disable-next-line react-hooks/incompatible-library */
  const virtualizer = useVirtualizer({
    count: results.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 52,
    overscan: 10,
    paddingStart: SEARCH_RESULTS_PADDING_START_PX,
    useFlushSync: false,
    getItemKey: (index) => {
      const result = results[index]
      return result ? `${result.message.channel}:${result.message.id}` : index
    },
  })

  React.useLayoutEffect(() => {
    parentRef.current?.scrollTo({ top: 0 })
  }, [scrollKey])

  return (
    <div
      ref={parentRef}
      className="chat-scroll h-full overflow-y-auto overscroll-y-contain"
    >
      <div
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((virtualItem) => {
          const result = results[virtualItem.index]
          if (!result) {
            return null
          }

          const channelLogin = normalizeChannelLogin(result.message.channel)
          const channelLabel = showChannelLabels
            ? (channelLabels.get(channelLogin) ?? channelLogin)
            : null

          return (
            <div
              key={virtualItem.key}
              data-index={virtualItem.index}
              ref={virtualizer.measureElement}
              className="absolute top-0 left-0 w-full"
              style={{
                transform: `translateY(${virtualItem.start}px)`,
              }}
            >
              {result.kind === "system" ? (
                <ChatSystemMessage
                  message={result.message}
                  timestampFormat={timestampFormat}
                  badgeCatalog={getBadgeCatalog(channelLogin)}
                  showTwitchBadges={showTwitchBadges}
                  showBadgeFallback={!hasBadgeSupport}
                  channelLabel={channelLabel}
                  onJumpToMessage={onJumpToMessage}
                />
              ) : (
                <ChatMessageRow
                  message={result.message}
                  timestampFormat={timestampFormat}
                  messageQuickActions={messageQuickActions}
                  deletedMessagesBehavior={deletedMessagesBehavior}
                  gifMessageAppearance={gifMessageAppearance}
                  account={account}
                  channelRoomId={getRoomId(channelLogin)}
                  selfChatState={getSelfChatState(channelLogin)}
                  badgeCatalog={getBadgeCatalog(channelLogin)}
                  getMemberBadge={getMemberBadge}
                  showBadgeFallback={!hasBadgeSupport}
                  showTwitchBadges={showTwitchBadges}
                  showMemberBadges={showMemberBadges}
                  searchHighlightRanges={result.highlightRanges}
                  usernameHighlightRanges={result.usernameHighlightRanges}
                  channelLabel={channelLabel}
                  onJumpToMessage={onJumpToMessage}
                />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function SearchEmptyState({
  hasQuery,
  onInsert,
}: {
  hasQuery: boolean
  onInsert: (insert: string) => void
}) {
  if (hasQuery) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
        <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-muted">
          <SearchIcon className="size-4 text-muted-foreground" />
        </div>
        <p className="text-sm text-muted-foreground">No messages found.</p>
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
      <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-muted">
        <SearchIcon className="size-4 text-muted-foreground" />
      </div>
      <p className="text-sm font-medium text-foreground">Search messages</p>
      <p className="mt-1 text-xs text-muted-foreground">
        Searches messages currently loaded in chat.
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-1.5">
        {["in:*", "!in:", "from:", "role:mod", "has:link", "has:event"].map(
          (insert) => (
            <Button
              key={insert}
              type="button"
              variant="outline"
              size="xs"
              className="font-mono"
              onMouseDown={(event) => {
                event.preventDefault()
                onInsert(insert)
              }}
            >
              {insert}
            </Button>
          )
        )}
      </div>
    </div>
  )
}

export function ChannelSearch() {
  const [open, setOpen] = React.useState(false)
  const [filters, setFilters] = React.useState<ChatSearchCommittedFilter[]>([])
  const [remainder, setRemainder] = React.useState("")
  const [cursor, setCursor] = React.useState(0)
  const [suggestionIndex, setSuggestionIndex] = React.useState(0)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const filterChipRefs = React.useRef<(HTMLButtonElement | null)[]>([])
  const pendingFocusRef = React.useRef<FilterChipFocusTarget | null>(null)
  const { registerSearch } = useHotkeyRegistry()
  const [inputFocused, setInputFocused] = React.useState(false)
  const [suggestionsDismissed, setSuggestionsDismissed] = React.useState(false)
  const {
    channels,
    account,
    loginWithTwitch,
    config,
    activeChannelLogin,
    setActiveChannel,
  } = usePeepochatSettings()
  const { visibleChannelLogins } = usePeepochatLayout()
  const {
    playerChatLogin,
    playerViewActive,
    playerMode,
    watchedChannelLogins,
    selectPlayer,
    setPlayerChat,
  } = usePeepochatPlayer()
  const {
    getComposerEmoteCatalog,
    getRoomId,
    getSelfChatState,
    hideBlockedUsers,
    isUserBlocked,
    blockUser,
    unblockUser,
  } = usePeepochatChat()

  const query = serializeChatSearchQuery(filters, remainder)
  const deferredQuery = React.useDeferredValue(query)
  const parsed = React.useMemo(() => parseChatSearchQuery(query), [query])
  const deferredParsed = React.useMemo(
    () =>
      deferredQuery === query ? parsed : parseChatSearchQuery(deferredQuery),
    [deferredQuery, parsed, query]
  )
  const savedChannelLogins = React.useMemo(
    () =>
      new Set(channels.map((channel) => normalizeChannelLogin(channel.login))),
    [channels]
  )
  const knownChannels = React.useMemo(() => {
    const known = channels.map((channel) => ({
      login: normalizeChannelLogin(channel.login),
      displayName: channel.displayName || channel.login,
    }))
    const seen = new Set(known.map((channel) => channel.login))
    for (const watchedLogin of watchedChannelLogins) {
      const login = normalizeChannelLogin(watchedLogin)
      if (login && !seen.has(login)) {
        seen.add(login)
        known.push({ login, displayName: login })
      }
    }
    return known
  }, [channels, watchedChannelLogins])
  const defaultChannelLogins = React.useMemo(() => {
    const logins =
      playerViewActive && playerChatLogin
        ? [playerChatLogin]
        : visibleChannelLogins
    return logins.map((login) => normalizeChannelLogin(login)).filter(Boolean)
  }, [playerChatLogin, playerViewActive, visibleChannelLogins])
  const searchChannelLogins = React.useMemo(
    () =>
      resolveSearchChannelLogins(parsed, defaultChannelLogins, knownChannels),
    [defaultChannelLogins, knownChannels, parsed]
  )
  const deferredSearchChannelLogins = React.useMemo(
    () =>
      deferredParsed === parsed
        ? searchChannelLogins
        : resolveSearchChannelLogins(
            deferredParsed,
            defaultChannelLogins,
            knownChannels
          ),
    [
      defaultChannelLogins,
      deferredParsed,
      knownChannels,
      parsed,
      searchChannelLogins,
    ]
  )
  const timelines = useSearchTimelines(searchChannelLogins, open)
  const deferredTimelines = useSearchTimelines(
    deferredSearchChannelLogins,
    open
  )
  const token = React.useMemo(
    () => getChatSearchTokenAtCursor(remainder, cursor),
    [cursor, remainder]
  )
  const tokenFilterText = token.text.startsWith(CHAT_SEARCH_NEGATION_PREFIX)
    ? token.text.slice(CHAT_SEARCH_NEGATION_PREFIX.length)
    : token.text
  const needsUsernames = tokenFilterText.toLowerCase().startsWith("from:")
  const usernames = React.useMemo(
    () =>
      needsUsernames
        ? collectRecentSearchUsernames(timelines)
        : EMPTY_SEARCH_USERNAMES,
    [needsUsernames, timelines]
  )
  const suggestions = React.useMemo(
    () =>
      getChatSearchSuggestions({
        token,
        query: remainder,
        parsed,
        channels: knownChannels,
        usernames,
      }),
    [knownChannels, parsed, remainder, token, usernames]
  )

  const [searchResultsCache] = React.useState(createChatSearchResultsCache)
  const nicknameEntries = config.nicknames.entries
  const nicknamesKey = React.useMemo(
    () =>
      nicknameEntries
        .map((entry) => `${entry.login}:${entry.nickname.toLowerCase()}`)
        .join("\0"),
    [nicknameEntries]
  )
  const getNicknameByLogin = React.useMemo(() => {
    const map = createNicknameByLoginMap(nicknameEntries)
    return (userName: string) => map.get(userName.trim().toLowerCase()) ?? null
  }, [nicknameEntries])
  const results = React.useMemo(
    () =>
      updateChatSearchResults(searchResultsCache, {
        open,
        parsed: deferredParsed,
        timelines: deferredTimelines,
        includeDeleted: config.chat.deletedMessagesBehavior !== "remove",
        hideBlockedUsers,
        getNicknameByLogin,
        nicknamesKey,
        isHidden: (message) =>
          (hideBlockedUsers &&
            isUserBlocked(message.userId, message.userName)) ||
          (config.chat.gifMessageAppearance === "disabled" &&
            messageHasChatGifs(message)),
        isSystemHidden: (message) =>
          hideBlockedUsers &&
          message.actor !== null &&
          isUserBlocked(message.actor.userId, message.actor.userName),
      }),
    [
      config.chat.deletedMessagesBehavior,
      config.chat.gifMessageAppearance,
      deferredParsed,
      deferredTimelines,
      getNicknameByLogin,
      hideBlockedUsers,
      isUserBlocked,
      nicknamesKey,
      open,
      searchResultsCache,
    ]
  )

  const channelLabels = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const channel of knownChannels) {
      map.set(channel.login, channel.displayName)
    }
    return map
  }, [knownChannels])

  const showChannelLabels = searchChannelLogins.length > 1
  const userCardChannelLogin =
    searchChannelLogins[0] ||
    normalizeChannelLogin(
      playerViewActive && playerChatLogin ? playerChatLogin : activeChannelLogin
    )
  const emoteCatalog = React.useMemo(
    () =>
      mergeComposerEmoteCatalogs(
        searchChannelLogins.map((login) => getComposerEmoteCatalog(login))
      ),
    [getComposerEmoteCatalog, searchChannelLogins]
  )
  const [recentBucketsCaches] = React.useState(
    () => new Map<string, RecentUserMessageBucketCache>()
  )
  const recentMessagesByUser = React.useMemo(
    () =>
      updateMergedRecentUserMessageBuckets(
        recentBucketsCaches,
        searchChannelLogins.map((login, index) => ({
          login,
          timeline: timelines[index] ?? [],
        }))
      ),
    [recentBucketsCaches, searchChannelLogins, timelines]
  )

  const getRecentMessages = React.useCallback(
    (target: UserCardTarget) => {
      if (target.userId) {
        return recentMessagesByUser.get(`id:${target.userId}`) ?? []
      }
      return (
        recentMessagesByUser.get(`login:${target.userName.toLowerCase()}`) ?? []
      )
    },
    [recentMessagesByUser]
  )

  const cssFontFamily = useChatFontFamily(config.chat.fontFamily)
  const presentationStyle = React.useMemo(
    () =>
      getChatPresentationStyle(
        {
          fontSizePx: config.chat.fontSizePx,
          emoteScale: config.chat.emoteScale,
        },
        cssFontFamily
      ),
    [config.chat.emoteScale, config.chat.fontSizePx, cssFontFamily]
  )
  const presentationClassName = cn(
    "chat-presentation flex min-h-0 flex-1 flex-col",
    config.chat.alternatingRowBackgrounds &&
      "chat-presentation--alternating-rows",
    config.chat.messageSeparators && "chat-presentation--message-separators"
  )

  const channelProfileImages = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const channel of channels) {
      if (channel.profileImageUrl) {
        map.set(normalizeChannelLogin(channel.login), channel.profileImageUrl)
      }
    }
    return map
  }, [channels])

  const scope = React.useMemo(() => {
    const scopeChannels = searchChannelLogins.map((login) => ({
      login,
      displayName: channelLabels.get(login) ?? login,
      profileImageUrl: channelProfileImages.get(login),
    }))
    const names = scopeChannels.map((channel) => channel.displayName)
    const listedNames = names.slice(0, MAX_SCOPE_TOOLTIP_CHANNELS).join(", ")
    const remainingNames = names.length - MAX_SCOPE_TOOLTIP_CHANNELS
    const description =
      remainingNames > 0
        ? `Searching ${listedNames} and ${remainingNames} more`
        : `Searching ${listedNames}`
    const hasInFilter = parsed.filters.some((filter) => filter.key === "in")

    if (scopeChannels.length === 0) {
      return {
        channels: scopeChannels,
        emptyLabel: hasInFilter ? "No matching channel" : "No channels",
        description: hasInFilter
          ? "No channels match these in: filters"
          : "Add a channel to search chat",
      }
    }

    return { channels: scopeChannels, emptyLabel: null, description }
  }, [channelLabels, channelProfileImages, parsed.filters, searchChannelLogins])

  const jumpToMessage = React.useCallback(
    (message: SearchJumpTarget) => {
      const login = message.channel
        ? normalizeChannelLogin(message.channel)
        : ""
      if (!login) {
        return
      }

      if (!defaultChannelLogins.includes(login)) {
        if (playerViewActive && watchedChannelLogins.includes(login)) {
          if (playerMode !== "multi") {
            selectPlayer(login)
          } else {
            setPlayerChat(login)
          }
        } else if (savedChannelLogins.has(login)) {
          setActiveChannel(login)
        } else {
          return
        }
      }

      setOpen(false)
      requestChatMessageJump(login, message.id)
    },
    [
      defaultChannelLogins,
      playerMode,
      playerViewActive,
      savedChannelLogins,
      selectPlayer,
      setActiveChannel,
      setPlayerChat,
      watchedChannelLogins,
    ]
  )

  const focusInput = React.useCallback((select = false) => {
    const input = inputRef.current
    if (!input) {
      return
    }
    input.focus()
    if (select) {
      input.select()
    }
  }, [])

  const applyFilterChipFocus = React.useCallback(
    (target: FilterChipFocusTarget) => {
      if (target.kind === "chip") {
        filterChipRefs.current[target.index]?.focus()
        return
      }

      const input = inputRef.current
      if (!input) {
        return
      }
      const nextCursor = target.cursor === "start" ? 0 : input.value.length
      input.focus()
      input.setSelectionRange(nextCursor, nextCursor)
      setCursor(nextCursor)
    },
    []
  )

  React.useLayoutEffect(() => {
    const target = pendingFocusRef.current
    if (!target) {
      return
    }
    pendingFocusRef.current = null
    applyFilterChipFocus(target)
  }, [applyFilterChipFocus, filters])

  const removeFilterAt = React.useCallback(
    (index: number, focusTarget: FilterChipFocusTarget) => {
      pendingFocusRef.current = focusTarget
      setFilters((current) =>
        current.filter((_, filterIndex) => filterIndex !== index)
      )
    },
    []
  )

  const handleFilterChipKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return
    }

    const lastIndex = filters.length - 1
    const inputStart: FilterChipFocusTarget = { kind: "input", cursor: "start" }

    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault()
        if (index > 0) {
          applyFilterChipFocus({ kind: "chip", index: index - 1 })
        }
        return
      case "ArrowRight":
        event.preventDefault()
        applyFilterChipFocus(
          index < lastIndex ? { kind: "chip", index: index + 1 } : inputStart
        )
        return
      case "Home":
        event.preventDefault()
        applyFilterChipFocus({ kind: "chip", index: 0 })
        return
      case "End":
        event.preventDefault()
        applyFilterChipFocus({ kind: "input", cursor: "end" })
        return
      case "Backspace":
        event.preventDefault()
        removeFilterAt(
          index,
          index > 0
            ? { kind: "chip", index: index - 1 }
            : lastIndex > 0
              ? { kind: "chip", index: 0 }
              : inputStart
        )
        return
      case "Delete":
        event.preventDefault()
        removeFilterAt(
          index,
          index < lastIndex ? { kind: "chip", index } : inputStart
        )
        return
    }
  }

  const moveCursor = React.useCallback((nextCursor: number) => {
    setCursor(nextCursor)
    requestAnimationFrame(() => {
      inputRef.current?.setSelectionRange(nextCursor, nextCursor)
    })
  }, [])

  const applyRemainderText = React.useCallback(
    (text: string, nextCursor?: number) => {
      setSuggestionsDismissed(false)
      const split = splitCommittedSearchQuery(text)
      if (split.filters.length > 0) {
        setFilters((current) => [...current, ...split.filters])
        setRemainder(split.remainder)
        setSuggestionIndex(0)
        moveCursor(nextCursor ?? split.remainder.length)
        return
      }

      setRemainder(text)
      setSuggestionIndex(0)
      if (nextCursor !== undefined) {
        moveCursor(nextCursor)
      }
    },
    [moveCursor]
  )

  const applySuggestion = React.useCallback(
    (suggestion: ChatSearchSuggestion) => {
      const next = replaceChatSearchToken(remainder, token, suggestion.insert)
      applyRemainderText(next.query, next.cursor)
      requestAnimationFrame(() => inputRef.current?.focus())
    },
    [applyRemainderText, remainder, token]
  )

  const insertFilter = React.useCallback(
    (insert: string) => {
      const next = replaceChatSearchToken(
        remainder,
        getChatSearchTokenAtCursor(remainder, remainder.length),
        insert
      )
      applyRemainderText(next.query, next.cursor)
      requestAnimationFrame(() => inputRef.current?.focus())
    },
    [applyRemainderText, remainder]
  )

  const clearSearch = React.useCallback(() => {
    setFilters([])
    setRemainder("")
    setCursor(0)
    setSuggestionIndex(0)
    focusInput()
  }, [focusInput])

  const openSearch = React.useCallback(
    (prefill?: string) => {
      if (prefill && !query.trim()) {
        const split = splitCommittedSearchQuery(prefill)
        setFilters(split.filters)
        setRemainder(split.remainder)
        setCursor(split.remainder.length)
      }
      setOpen(true)
    },
    [query]
  )

  React.useEffect(() => {
    return registerSearch({
      open: (prefill?: string) => {
        openSearch(prefill)
      },
      openWithFilters: (nextFilters: ChatSearchCommittedFilter[]) => {
        setFilters(nextFilters)
        setRemainder("")
        setCursor(0)
        setSuggestionIndex(0)
        setSuggestionsDismissed(false)
        setOpen(true)
        requestAnimationFrame(() => focusInput())
      },
      close: () => {
        setOpen(false)
      },
      isOpen: () => open,
    })
  }, [focusInput, open, openSearch, registerSearch])

  const visibleSuggestions =
    inputFocused && !suggestionsDismissed ? suggestions : []
  const activeSuggestionIndex =
    visibleSuggestions.length === 0
      ? 0
      : Math.min(suggestionIndex, visibleSuggestions.length - 1)

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) {
      return
    }

    if (
      event.key === "Backspace" &&
      remainder.length === 0 &&
      filters.length > 0 &&
      (event.currentTarget.selectionStart ?? 0) === 0
    ) {
      event.preventDefault()
      setFilters((current) => current.slice(0, -1))
      return
    }

    if (
      (event.key === "ArrowLeft" || event.key === "Home") &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      filters.length > 0 &&
      event.currentTarget.selectionStart === 0 &&
      event.currentTarget.selectionEnd === 0
    ) {
      event.preventDefault()
      applyFilterChipFocus({
        kind: "chip",
        index: event.key === "Home" ? 0 : filters.length - 1,
      })
      return
    }

    if (visibleSuggestions.length === 0) {
      if (
        suggestions.length > 0 &&
        event.key === "ArrowDown" &&
        suggestionsDismissed
      ) {
        event.preventDefault()
        setSuggestionsDismissed(false)
      }
      return
    }

    if (event.key === "ArrowDown") {
      event.preventDefault()
      setSuggestionIndex((current) => {
        const clamped = Math.min(current, visibleSuggestions.length - 1)
        return clamped + 1 >= visibleSuggestions.length ? 0 : clamped + 1
      })
      return
    }
    if (event.key === "ArrowUp") {
      event.preventDefault()
      setSuggestionIndex((current) => {
        const clamped = Math.min(current, visibleSuggestions.length - 1)
        return clamped - 1 < 0 ? visibleSuggestions.length - 1 : clamped - 1
      })
      return
    }
    if (event.key === "Enter" || event.key === "Tab") {
      const suggestion = visibleSuggestions[activeSuggestionIndex]
      if (suggestion) {
        event.preventDefault()
        applySuggestion(suggestion)
      }
    }
  }

  const hasQuery = isChatSearchQueryActive(parsed)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Tooltip>
        <DialogTrigger asChild>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="relative flex h-7 cursor-pointer items-center gap-1.5 border border-border px-1.5 text-sm"
              aria-label="Search messages"
              aria-keyshortcuts="Control+F Meta+F Alt+F"
            >
              <SearchIcon className="size-3.5" />
              <span className="hidden font-medium sm:inline">Search</span>
              <AltHint
                label={getAltHintKey("search.open")}
                className="-right-1.5 -bottom-1.5"
              />
            </Button>
          </TooltipTrigger>
        </DialogTrigger>
        <TooltipContent>Search messages</TooltipContent>
      </Tooltip>

      <DialogContent
        data-hotkey-surface="search"
        showCloseButton={false}
        className="flex h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:h-[min(36rem,70vh)] sm:w-[min(42rem,80vw)] sm:max-w-none"
        onEscapeKeyDown={(event) => {
          if (visibleSuggestions.length > 0) {
            event.preventDefault()
            setSuggestionsDismissed(true)
          }
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          inputRef.current?.focus()
        }}
        onInteractOutside={(event) => {
          if (shouldPreventSearchDismiss(event.target)) {
            event.preventDefault()
          }
        }}
        onPointerDownOutside={(event) => {
          if (shouldPreventSearchDismiss(event.target)) {
            event.preventDefault()
          }
        }}
        onFocusOutside={(event) => {
          if (shouldPreventSearchDismiss(event.target)) {
            event.preventDefault()
          }
        }}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border py-2 pr-2 pl-4">
          <div className="min-w-0">
            <DialogTitle className="truncate text-sm">Search</DialogTitle>
            <DialogDescription className="sr-only">
              Search loaded chat messages with filters like from:, in:, role:,
              and has:.
            </DialogDescription>
          </div>
          <div className="flex min-w-0 items-center gap-2">
            {hasQuery ? (
              <p
                className="truncate text-xs text-muted-foreground tabular-nums"
                aria-live="polite"
              >
                {results.length.toLocaleString()}{" "}
                {results.length === 1 ? "result" : "results"}
              </p>
            ) : null}
            <SearchScope
              channels={scope.channels}
              emptyLabel={scope.emptyLabel}
              description={scope.description}
            />
            <DialogClose asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="Close search"
              >
                <XIcon className="size-4" />
              </Button>
            </DialogClose>
          </div>
        </div>

        <div className="relative z-10 shrink-0 border-b border-border px-4 py-3">
          <div
            className="flex min-h-9 cursor-text flex-wrap items-center gap-1 rounded-lg border border-input bg-transparent px-2 py-1 transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30"
            onClick={() => inputRef.current?.focus()}
          >
            {filters.map((filter, index) => (
              <Badge
                key={`${formatChatSearchFilter(filter)}:${index}`}
                variant={filter.negated ? "destructive" : "default"}
                asChild
              >
                <button
                  ref={(element) => {
                    filterChipRefs.current[index] = element
                  }}
                  type="button"
                  className="h-5 max-w-full cursor-pointer rounded-md px-1.5 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                  aria-label={`Remove ${formatChatSearchFilter(filter)}`}
                  aria-keyshortcuts="Backspace Delete"
                  onClick={(event) => {
                    event.stopPropagation()
                    removeFilterAt(index, { kind: "input", cursor: "end" })
                  }}
                  onKeyDown={(event) => handleFilterChipKeyDown(event, index)}
                >
                  {formatChatSearchFilter(filter)}
                </button>
              </Badge>
            ))}
            <input
              ref={inputRef}
              value={remainder}
              placeholder={
                filters.length === 0
                  ? "Start typing or use filters..."
                  : undefined
              }
              className="min-w-[8ch] flex-1 border-0 bg-transparent px-0.5 py-0.5 text-sm outline-none placeholder:text-muted-foreground"
              role="combobox"
              aria-label="Search messages"
              aria-autocomplete="list"
              aria-expanded={visibleSuggestions.length > 0}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                const nextValue = event.target.value
                const split = splitCommittedSearchQuery(nextValue)
                if (split.filters.length > 0) {
                  applyRemainderText(nextValue, split.remainder.length)
                  return
                }
                setRemainder(nextValue)
                setCursor(event.target.selectionStart ?? nextValue.length)
                setSuggestionIndex(0)
                setSuggestionsDismissed(false)
              }}
              onFocus={() => {
                setInputFocused(true)
                setSuggestionsDismissed(false)
              }}
              onBlur={() => setInputFocused(false)}
              onClick={(event) => {
                event.stopPropagation()
                setCursor(event.currentTarget.selectionStart ?? 0)
              }}
              onKeyUp={(event) => {
                setCursor(event.currentTarget.selectionStart ?? 0)
              }}
              onKeyDown={handleInputKeyDown}
            />
            {hasQuery ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="ml-auto shrink-0 text-muted-foreground"
                aria-label="Clear search"
                onClick={(event) => {
                  event.stopPropagation()
                  clearSearch()
                }}
              >
                <XIcon className="size-3.5" />
              </Button>
            ) : null}
          </div>
          <SearchSuggestions
            suggestions={visibleSuggestions}
            activeIndex={activeSuggestionIndex}
            onSelect={applySuggestion}
          />
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <UserCardProvider
            account={account}
            channelLogin={userCardChannelLogin}
            channelRoomId={getRoomId(userCardChannelLogin)}
            selfChatState={getSelfChatState(userCardChannelLogin)}
            loginWithTwitch={loginWithTwitch}
            getRecentMessages={getRecentMessages}
            timestampFormat={config.chat.messageTimestampFormat}
            sections={config.chat.userCard}
            isUserBlocked={isUserBlocked}
            blockUser={blockUser}
            unblockUser={unblockUser}
            getChannelRoomId={getRoomId}
            getChannelSelfChatState={getSelfChatState}
          >
            <EmoteCardProvider catalog={emoteCatalog}>
              <ChatHoverTooltipProvider>
                <div
                  className={presentationClassName}
                  style={presentationStyle}
                >
                  {results.length > 0 ? (
                    <div className="min-h-0 flex-1">
                      <SearchResultsList
                        results={results}
                        showChannelLabels={showChannelLabels}
                        channelLabels={channelLabels}
                        scrollKey={deferredQuery}
                        onJumpToMessage={jumpToMessage}
                      />
                    </div>
                  ) : (
                    <SearchEmptyState
                      hasQuery={hasQuery}
                      onInsert={insertFilter}
                    />
                  )}
                </div>
              </ChatHoverTooltipProvider>
            </EmoteCardProvider>
          </UserCardProvider>
        </div>
      </DialogContent>
    </Dialog>
  )
}
