import * as React from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { SearchIcon, SmileIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { EmoteCardPopover } from "@/components/chat/emote-card/popover"
import { toEmoteCardTarget } from "@/lib/chat/emotes/card"
import { isSevenTvZeroWidthEmote } from "@/lib/seventv/emotes"
import { Spinner } from "@/components/ui/spinner"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type {
  ComposerEmote,
  ComposerEmoteCatalog,
  EmotePickerCategory,
  EmotePickerPlatformId,
} from "@/lib/chat/emotes/catalog"
import {
  findPickerCategory,
  getDefaultPickerSelection,
} from "@/lib/chat/emotes/catalog"
import { PickerIcon } from "@/components/chat/composer/picker-icon"
import {
  determineEmoteRatioBucket,
  emotePickerCellWidthClass,
  emotePickerEmoteKey,
  packEmotePickerRows,
  sortPickerEmotes,
  type EmoteRatioBucket,
} from "@/lib/chat/emotes/picker-layout"
import { cn } from "@/lib/utils"

const DEFAULT_RATIO_BUCKET: EmoteRatioBucket = 1
const EMOTE_ROW_HEIGHT_PX = 36
const EMOTE_ROW_GAP_PX = 4
const EMOTE_GRID_PADDING_PX = 6
const FALLBACK_GRID_WIDTH_PX = 304
const MAX_CACHED_RATIO_BUCKETS = 4096

const knownEmoteRatioBuckets = new Map<string, EmoteRatioBucket>()

function rememberEmoteRatioBucket(key: string, bucket: EmoteRatioBucket) {
  if (bucket === DEFAULT_RATIO_BUCKET && !knownEmoteRatioBuckets.has(key)) {
    return
  }
  if (
    !knownEmoteRatioBuckets.has(key) &&
    knownEmoteRatioBuckets.size >= MAX_CACHED_RATIO_BUCKETS
  ) {
    const oldest = knownEmoteRatioBuckets.keys().next().value
    if (oldest !== undefined) {
      knownEmoteRatioBuckets.delete(oldest)
    }
  }
  knownEmoteRatioBuckets.set(key, bucket)
}

type EmotePickerProps = {
  catalog: ComposerEmoteCatalog
  loading?: boolean
  disabled?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (code: string) => void
}

export function EmotePicker({
  catalog,
  loading = false,
  disabled = false,
  open,
  onOpenChange,
  onSelect,
}: EmotePickerProps) {
  const [query, setQuery] = React.useState("")
  const searchInputRef = React.useRef<HTMLInputElement>(null)
  const [platformId, setPlatformId] =
    React.useState<EmotePickerPlatformId>("twitch")
  const [categoryId, setCategoryId] = React.useState("")
  const [wasOpen, setWasOpen] = React.useState(open)

  if (open !== wasOpen) {
    setWasOpen(open)
    if (!open) {
      setQuery("")
    } else {
      const defaults = getDefaultPickerSelection(catalog)
      if (defaults) {
        setPlatformId(defaults.platformId)
        setCategoryId(defaults.categoryId)
      }
    }
  }

  React.useEffect(() => {
    if (disabled && open) {
      onOpenChange(false)
    }
  }, [disabled, open, onOpenChange])

  const searchResults = React.useMemo(() => {
    const normalized = query.trim().toLowerCase()
    if (!normalized) return []

    return [...catalog.byCode.values()]
      .filter((emote) => emote.code.toLowerCase().includes(normalized))
      .slice(0, 96)
  }, [catalog, query])

  const activePlatform = React.useMemo(
    () => catalog.platforms.find((platform) => platform.id === platformId),
    [catalog.platforms, platformId]
  )

  const handleOpenAutoFocus = (event: Event) => {
    event.preventDefault()
    searchInputRef.current?.focus()
  }

  const handleOpenChange = (next: boolean) => {
    if (next && disabled) {
      return
    }

    onOpenChange(next)
  }

  const handleSelect = React.useCallback(
    (code: string) => {
      onSelect(code)
      onOpenChange(false)
    },
    [onOpenChange, onSelect]
  )

  const handlePlatformChange = (value: string) => {
    const nextPlatformId = value as EmotePickerPlatformId
    setPlatformId(nextPlatformId)

    const platform = catalog.platforms.find(
      (entry) => entry.id === nextPlatformId
    )
    const nextCategoryId = platform?.categories[0]?.id ?? ""
    if (nextCategoryId) {
      setCategoryId(nextCategoryId)
    }
  }

  const resolvedCategoryId = React.useMemo(() => {
    if (!activePlatform) {
      return categoryId
    }

    const categoryStillValid = activePlatform.categories.some(
      (category) => category.id === categoryId
    )

    return categoryStillValid
      ? categoryId
      : (activePlatform.categories[0]?.id ?? categoryId)
  }, [activePlatform, categoryId])

  const resolvedCategory = React.useMemo(
    () =>
      query.trim()
        ? null
        : findPickerCategory(catalog, platformId, resolvedCategoryId),
    [catalog, platformId, query, resolvedCategoryId]
  )

  return (
    <Popover open={open && !disabled} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={disabled}
              aria-label="Open emote picker"
              className="text-muted-foreground hover:bg-muted/70 hover:text-foreground"
            >
              <SmileIcon className="size-4" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Emote picker</TooltipContent>
      </Tooltip>

      <PopoverContent
        side="top"
        align="end"
        sideOffset={6}
        onOpenAutoFocus={handleOpenAutoFocus}
        className="flex h-[min(19.5rem,62vh)] w-[min(23.5rem,calc(100vw-1rem))] flex-col overflow-hidden p-0"
        onWheel={(event) => event.stopPropagation()}
      >
        {query.trim() ? (
          <EmoteGrid emotes={searchResults} onSelect={handleSelect} />
        ) : loading ? (
          <div className="flex flex-1 items-center justify-center p-4 text-center text-sm text-muted-foreground">
            <Spinner
              className="size-5 text-muted-foreground"
              aria-label="Loading emotes"
            />
          </div>
        ) : catalog.platforms.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-4 text-center text-sm text-muted-foreground">
            Emotes load after the channel connects.
          </div>
        ) : (
          <Tabs
            value={platformId}
            onValueChange={handlePlatformChange}
            className="flex min-h-0 flex-1 flex-col gap-0"
          >
            <PlatformTabs platforms={catalog.platforms} />

            {activePlatform ? (
              <div className="flex min-h-0 flex-1">
                <CategoryNav
                  categories={activePlatform.categories}
                  activeId={resolvedCategoryId}
                  onSelect={setCategoryId}
                />

                <EmoteGrid
                  emotes={resolvedCategory?.emotes ?? []}
                  onSelect={handleSelect}
                />
              </div>
            ) : null}
          </Tabs>
        )}

        <div className="relative shrink-0 border-t border-border/80">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search…"
            className="h-8 rounded-none rounded-b-md border-0 py-0 pr-2.5 pl-8 text-sm shadow-none focus-visible:ring-0"
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}

function PlatformTabs({
  platforms,
}: {
  platforms: ComposerEmoteCatalog["platforms"]
}) {
  return (
    <TabsList
      variant="line"
      className="grid h-9! w-full shrink-0 gap-0 rounded-none border-b border-border/80 bg-popover p-0 **:data-[slot=tabs-trigger]:after:hidden"
      style={{
        gridTemplateColumns: `repeat(${platforms.length}, minmax(0, 1fr))`,
      }}
    >
      {platforms.map((platform) => (
        <TabsTrigger
          key={platform.id}
          value={platform.id}
          className={cn(
            "group/tab relative h-9! min-h-0 w-full min-w-0 flex-row items-center justify-center gap-1.5 rounded-none border-0 px-2 py-0 shadow-none after:hidden",
            "text-muted-foreground hover:text-foreground",
            "data-[state=active]:bg-transparent data-[state=active]:text-foreground"
          )}
        >
          <PickerIcon src={platform.iconSrc} className="size-4 shrink-0" />
          <span className="truncate text-xs leading-none font-medium">
            {platform.label}
          </span>
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-2 bottom-0 z-10 h-0.5 rounded-full bg-primary opacity-0 transition-opacity group-data-[state=active]/tab:opacity-100"
          />
        </TabsTrigger>
      ))}
    </TabsList>
  )
}

function CategoryNav({
  categories,
  activeId,
  onSelect,
}: {
  categories: EmotePickerCategory[]
  activeId: string
  onSelect: (id: string) => void
}) {
  return (
    <nav
      className="flex w-14 shrink-0 flex-col gap-1 overflow-x-hidden overflow-y-auto overscroll-contain border-r border-border/80 py-1.5"
      aria-label="Emote categories"
    >
      {categories.map((category) => {
        const active = activeId === category.id

        return (
          <Tooltip key={category.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={category.label}
                aria-current={active ? "true" : undefined}
                onClick={() => onSelect(category.id)}
                className={cn(
                  "mx-auto box-border flex size-8 shrink-0 items-center justify-center rounded-full transition-colors",
                  active
                    ? "border-2 border-primary"
                    : "border-2 border-transparent opacity-75 hover:border-border hover:opacity-100"
                )}
              >
                <PickerIcon src={category.iconSrc} rounded className="size-6" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8} className="z-[60]">
              {category.label}
            </TooltipContent>
          </Tooltip>
        )
      })}
    </nav>
  )
}

function EmoteGrid({
  emotes,
  onSelect,
}: {
  emotes: ComposerEmote[]
  onSelect: (code: string) => void
}) {
  const emoteSetKey = React.useMemo(
    () => emotes.map((emote) => emotePickerEmoteKey(emote)).join("\0"),
    [emotes]
  )

  return <EmoteGridBody key={emoteSetKey} emotes={emotes} onSelect={onSelect} />
}

function EmoteGridBody({
  emotes,
  onSelect,
}: {
  emotes: ComposerEmote[]
  onSelect: (code: string) => void
}) {
  const scrollContainerRef = React.useRef<HTMLDivElement>(null)
  const pendingFocusIndexRef = React.useRef<number | null>(null)
  const [containerWidth, setContainerWidth] = React.useState(0)
  const [ratioBuckets, setRatioBuckets] = React.useState<
    Map<string, EmoteRatioBucket>
  >(() => {
    const initial = new Map<string, EmoteRatioBucket>()
    for (const emote of emotes) {
      const key = emotePickerEmoteKey(emote)
      const cached = knownEmoteRatioBuckets.get(key)
      if (cached !== undefined && cached !== DEFAULT_RATIO_BUCKET) {
        initial.set(key, cached)
      }
    }
    return initial
  })

  const [orderedEmotes] = React.useState(() =>
    sortPickerEmotes(
      emotes,
      (emote) =>
        knownEmoteRatioBuckets.get(emotePickerEmoteKey(emote)) ??
        DEFAULT_RATIO_BUCKET
    )
  )

  React.useLayoutEffect(() => {
    const element = scrollContainerRef.current
    if (!element) {
      return
    }

    const updateWidth = () => {
      const nextWidth = element.clientWidth
      if (nextWidth > 0) {
        setContainerWidth((current) =>
          current === nextWidth ? current : nextWidth
        )
      }
    }

    updateWidth()
    if (typeof ResizeObserver === "undefined") {
      return
    }

    const observer = new ResizeObserver(updateWidth)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const rows = React.useMemo(() => {
    const effectiveWidth =
      containerWidth > 0 ? containerWidth : FALLBACK_GRID_WIDTH_PX
    const availableWidth = Math.max(
      36,
      effectiveWidth - EMOTE_GRID_PADDING_PX * 2
    )
    return packEmotePickerRows(
      orderedEmotes,
      (emote) =>
        ratioBuckets.get(emotePickerEmoteKey(emote)) ?? DEFAULT_RATIO_BUCKET,
      availableWidth,
      EMOTE_ROW_GAP_PX
    )
  }, [containerWidth, orderedEmotes, ratioBuckets])

  const rowIndexByEmoteIndex = React.useMemo(() => {
    const map = new Map<number, { rowIndex: number; colIndex: number }>()
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex]!
      for (let colIndex = 0; colIndex < row.items.length; colIndex += 1) {
        map.set(row.items[colIndex]!.index, { rowIndex, colIndex })
      }
    }
    return map
  }, [rows])

  /* eslint-disable-next-line react-hooks/incompatible-library */
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => EMOTE_ROW_HEIGHT_PX + EMOTE_ROW_GAP_PX,
    overscan: 4,
    paddingStart: EMOTE_GRID_PADDING_PX,
    paddingEnd: EMOTE_GRID_PADDING_PX,
    enabled: rows.length > 0,
  })

  const focusEmoteIndex = React.useCallback(
    (targetIndex: number) => {
      const clamped = Math.max(0, Math.min(orderedEmotes.length - 1, targetIndex))
      const location = rowIndexByEmoteIndex.get(clamped)
      if (!location) {
        return
      }

      pendingFocusIndexRef.current = clamped
      virtualizer.scrollToIndex(location.rowIndex, { align: "auto" })

      const tryFocus = () => {
        const container = scrollContainerRef.current
        if (!container || pendingFocusIndexRef.current !== clamped) {
          return
        }
        const button = container.querySelector<HTMLButtonElement>(
          `button[data-emote-index="${clamped}"]`
        )
        if (button) {
          pendingFocusIndexRef.current = null
          button.focus()
        }
      }

      tryFocus()
      if (pendingFocusIndexRef.current === clamped) {
        window.requestAnimationFrame(tryFocus)
      }
    },
    [orderedEmotes.length, rowIndexByEmoteIndex, virtualizer]
  )

  const handleGridKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null
      const indexAttr = target?.getAttribute("data-emote-index")
      if (indexAttr === null || indexAttr === undefined) {
        return
      }

      const currentIndex = Number.parseInt(indexAttr, 10)
      if (!Number.isFinite(currentIndex)) {
        return
      }

      const location = rowIndexByEmoteIndex.get(currentIndex)
      if (!location) {
        return
      }

      switch (event.key) {
        case "ArrowRight":
          event.preventDefault()
          focusEmoteIndex(currentIndex + 1)
          return
        case "ArrowLeft":
          event.preventDefault()
          focusEmoteIndex(currentIndex - 1)
          return
        case "ArrowDown": {
          event.preventDefault()
          const nextRow = rows[location.rowIndex + 1]
          if (!nextRow) {
            return
          }
          const nextItem =
            nextRow.items[
              Math.min(location.colIndex, nextRow.items.length - 1)
            ]
          if (nextItem) {
            focusEmoteIndex(nextItem.index)
          }
          return
        }
        case "ArrowUp": {
          event.preventDefault()
          const prevRow = rows[location.rowIndex - 1]
          if (!prevRow) {
            return
          }
          const prevItem =
            prevRow.items[
              Math.min(location.colIndex, prevRow.items.length - 1)
            ]
          if (prevItem) {
            focusEmoteIndex(prevItem.index)
          }
          return
        }
        case "Home":
          event.preventDefault()
          focusEmoteIndex(0)
          return
        case "End":
          event.preventDefault()
          focusEmoteIndex(orderedEmotes.length - 1)
          return
      }
    },
    [focusEmoteIndex, orderedEmotes.length, rowIndexByEmoteIndex, rows]
  )

  const noteDimensions = React.useCallback(
    (emote: ComposerEmote, width: number, height: number) => {
      const key = emotePickerEmoteKey(emote)
      const bucket = determineEmoteRatioBucket(width, height)
      rememberEmoteRatioBucket(key, bucket)
      setRatioBuckets((previous) => {
        const currentBucket = previous.get(key) ?? DEFAULT_RATIO_BUCKET
        if (currentBucket === bucket) {
          return previous
        }
        return new Map(previous).set(key, bucket)
      })
    },
    []
  )

  if (emotes.length === 0) {
    return (
      <div className="flex min-h-20 flex-1 items-center justify-center p-4 text-center text-xs text-muted-foreground">
        None available.
      </div>
    )
  }

  return (
    <div
      ref={scrollContainerRef}
      onKeyDown={handleGridKeyDown}
      className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
    >
      <div
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const row = rows[virtualRow.index]
          if (!row) {
            return null
          }

          return (
            <div
              key={virtualRow.key}
              className="absolute top-0 left-0 flex w-full justify-center gap-1 px-1.5"
              style={{
                height: EMOTE_ROW_HEIGHT_PX,
                transform: `translateY(${virtualRow.start}px)`,
              }}
            >
              {row.items.map(({ emote, index }) => (
                <EmoteGridItem
                  key={emotePickerEmoteKey(emote)}
                  emote={emote}
                  emoteIndex={index}
                  ratioBucket={
                    ratioBuckets.get(emotePickerEmoteKey(emote)) ??
                    DEFAULT_RATIO_BUCKET
                  }
                  onDimensions={noteDimensions}
                  onSelect={onSelect}
                />
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const EmoteGridItem = React.memo(function EmoteGridItem({
  emote,
  emoteIndex,
  ratioBucket,
  onDimensions,
  onSelect,
}: {
  emote: ComposerEmote
  emoteIndex: number
  ratioBucket: EmoteRatioBucket
  onDimensions: (emote: ComposerEmote, width: number, height: number) => void
  onSelect: (code: string) => void
}) {
  const target = React.useMemo(() => toEmoteCardTarget(emote), [emote])
  const zeroWidth = isSevenTvZeroWidthEmote(emote)

  return (
    <div
      className={cn(
        "h-9 max-w-full min-w-0 shrink-0",
        emotePickerCellWidthClass(ratioBucket)
      )}
    >
      <EmoteCardPopover target={target} openOnClick={false}>
        <button
          type="button"
          data-emote-index={emoteIndex}
          aria-label={emote.code}
          className={cn(
            "grid h-9 w-full min-w-0 cursor-pointer overflow-hidden rounded-md bg-muted/15 transition-colors hover:bg-muted/50",
            zeroWidth && "ring-1 ring-[rgb(220,170,50)]"
          )}
          onClick={() => onSelect(emote.code)}
        >
          <img
            src={emote.imageUrl}
            alt=""
            className="m-auto max-h-9 max-w-full object-contain"
            loading="lazy"
            decoding="async"
            onLoad={(event) => {
              const img = event.currentTarget
              onDimensions(emote, img.naturalWidth, img.naturalHeight)
            }}
          />
        </button>
      </EmoteCardPopover>
    </div>
  )
})
