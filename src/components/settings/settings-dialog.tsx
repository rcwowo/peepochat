import * as React from "react"
import { InfoIcon, XIcon } from "lucide-react"

import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { APP_BRANDING } from "@/lib/branding"
import { getAppVersion } from "@/lib/changelog"
import { Spinner } from "@/components/ui/spinner"
import { useSpeechAvailability } from "@/hooks/tts/use-browser-voices"
import { IS_DEV } from "@/lib/dev/is-dev"
import {
  ABOUT_CATEGORY,
  NAV_GROUPS,
  RESOURCE_CATEGORIES,
  TTS_CATEGORY_IDS,
  type SettingsCategory,
  type SettingsCategoryEntry,
} from "@/components/settings/settings-categories"
import {
  installSettingsPortaledLayerPointerGuard,
  shouldPreventSettingsDismiss,
} from "@/lib/settings/settings-portaled-layers"

const AboutTab = React.lazy(async () => {
  const module = await import("@/components/settings/about-tab")
  return { default: module.AboutTab }
})
const AppearanceTab = React.lazy(async () => {
  const module = await import("@/components/settings/appearance-tab")
  return { default: module.AppearanceTab }
})
const ChatTab = React.lazy(async () => {
  const module = await import("@/components/settings/chat-tab")
  return { default: module.ChatTab }
})
const ChangelogTab = React.lazy(async () => {
  const module = await import("@/components/settings/changelog-tab")
  return { default: module.ChangelogTab }
})
const HelpTab = React.lazy(async () => {
  const module = await import("@/components/settings/help-tab")
  return { default: module.HelpTab }
})
const DataManagementTab = React.lazy(async () => {
  const module = await import("@/components/settings/data-management-tab")
  return { default: module.DataManagementTab }
})
const HighlightsTab = React.lazy(async () => {
  const module = await import("@/components/settings/highlights-tab")
  return { default: module.HighlightsTab }
})
const UsersTab = React.lazy(async () => {
  const module = await import("@/components/settings/users-tab")
  return { default: module.UsersTab }
})
const PlayerTab = React.lazy(async () => {
  const module = await import("@/components/settings/player-tab")
  return { default: module.PlayerTab }
})
const TtsCommandsTab = React.lazy(async () => {
  const module = await import("@/components/settings/tts/tts-commands-tab")
  return { default: module.TtsCommandsTab }
})
const TtsSoundsTab = React.lazy(async () => {
  const module = await import("@/components/settings/tts/tts-sounds-tab")
  return { default: module.TtsSoundsTab }
})
const TtsSpeechTab = React.lazy(async () => {
  const module = await import("@/components/settings/tts/tts-speech-tab")
  return { default: module.TtsSpeechTab }
})
const TtsVoicesTab = React.lazy(async () => {
  const module = await import("@/components/settings/tts/tts-voices-tab")
  return { default: module.TtsVoicesTab }
})

const DeveloperTab = IS_DEV
  ? React.lazy(async () => {
      const module = await import("@/components/settings/developer-tab")
      return { default: module.DeveloperTab }
    })
  : null

function SettingsTabFallback() {
  return (
    <div className="flex min-h-40 items-center justify-center p-6">
      <Spinner
        className="size-5 text-muted-foreground"
        aria-label="Loading settings"
      />
    </div>
  )
}

export type { SettingsCategory }

const TTS_UNAVAILABLE_LABEL = "Chatvoice isn't available in this browser"

function NavRowButton({
  category,
  selected,
  disabledReason,
  onSelect,
}: {
  category: SettingsCategoryEntry
  selected: boolean
  disabledReason?: string
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      aria-label={
        disabledReason
          ? `${category.label} (${disabledReason})`
          : category.label
      }
      aria-current={selected ? "page" : undefined}
      title={disabledReason}
      disabled={Boolean(disabledReason)}
      onClick={onSelect}
      className={cn(
        "flex h-8 w-full shrink-0 items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:cursor-not-allowed disabled:opacity-45 max-sm:h-9 max-sm:w-9 max-sm:justify-center max-sm:px-0",
        selected
          ? "bg-primary/10 text-foreground dark:bg-primary/20"
          : "text-muted-foreground enabled:hover:bg-foreground/[0.04] enabled:hover:text-foreground"
      )}
    >
      <category.icon className="size-4 shrink-0" />
      <span aria-hidden className="truncate max-sm:hidden">
        {category.label}
      </span>
    </button>
  )
}

function NavGroupInfo({ label, info }: { label: string; info: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`About ${label}: ${info}`}
          className="inline-flex size-4 cursor-help items-center justify-center rounded-sm text-muted-foreground/60 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/35"
        >
          <InfoIcon className="size-3" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-60 text-pretty">
        {info}
      </TooltipContent>
    </Tooltip>
  )
}

function BrandFooter({
  active,
  onOpenAbout,
}: {
  active: boolean
  onOpenAbout: () => void
}) {
  return (
    <button
      type="button"
      aria-label={`About ${APP_BRANDING.title}`}
      aria-current={active ? "page" : undefined}
      onClick={onOpenAbout}
      className={cn(
        "mt-auto flex shrink-0 items-center gap-2.5 border-t px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/35 max-sm:justify-center",
        active
          ? "border-primary/20 bg-primary/10 dark:bg-primary/20"
          : "border-border/60 hover:bg-foreground/[0.04]"
      )}
    >
      <img
        src={APP_BRANDING.appIcon}
        alt=""
        className="size-7 shrink-0 rounded-md border border-border/40 object-cover"
      />
      <div aria-hidden className="min-w-0 leading-tight max-sm:hidden">
        <p className="truncate text-xs font-semibold">{APP_BRANDING.title}</p>
        <p className="mt-0.5 font-mono text-[10px] text-muted-foreground/80">
          v{getAppVersion()}
        </p>
      </div>
    </button>
  )
}

export function SettingsDialog({
  open,
  onOpenChange,
  initialCategory,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialCategory?: SettingsCategory
}) {
  const [activeCategory, setActiveCategory] =
    React.useState<SettingsCategory>("appearance")
  const [openSnapshot, setOpenSnapshot] = React.useState({
    open,
    initialCategory,
  })
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const ttsUnavailable = useSpeechAvailability() === "unavailable"

  if (
    open !== openSnapshot.open ||
    initialCategory !== openSnapshot.initialCategory
  ) {
    setOpenSnapshot({ open, initialCategory })
    if (open && initialCategory) {
      setActiveCategory(initialCategory)
    }
  }

  if (ttsUnavailable && TTS_CATEGORY_IDS.has(activeCategory)) {
    setActiveCategory("appearance")
  }

  React.useEffect(() => {
    if (!open) {
      return
    }

    return installSettingsPortaledLayerPointerGuard()
  }, [open])

  React.useEffect(() => {
    scrollRef.current?.scrollTo(0, 0)
  }, [activeCategory])

  const handleSelect = (category: SettingsCategoryEntry) => {
    setActiveCategory(category.id)
  }

  const activeEntry =
    [
      ...NAV_GROUPS.flatMap((group) => group.categories),
      ...RESOURCE_CATEGORIES,
      ABOUT_CATEGORY,
    ].find((category) => category.id === activeCategory) ?? null
  const activeDescription =
    typeof activeEntry?.description === "function"
      ? activeEntry.description()
      : activeEntry?.description

  const preventGuardedEscapeDismiss = (event: KeyboardEvent) => {
    if (
      event.target instanceof Element &&
      event.target.closest(
        "[data-settings-inline-edit], [data-settings-sorting]"
      )
    ) {
      event.preventDefault()
    }
  }

  const preventPortaledDismiss = (event: {
    target: EventTarget | null
    preventDefault: () => void
  }) => {
    if (shouldPreventSettingsDismiss(event.target)) {
      event.preventDefault()
    }
  }

  const navGroups = [
    ...NAV_GROUPS,
    { label: "Resources", categories: RESOURCE_CATEGORIES },
  ]

  return (
    <Dialog open={open} onOpenChange={onOpenChange} modal={false}>
      <DialogContent
        showCloseButton={false}
        data-hotkey-surface="settings"
        aria-describedby={undefined}
        className="flex flex-col gap-0 overflow-hidden p-0 max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:ring-0 sm:h-[min(calc(100dvh-4rem),52rem)] sm:w-[min(calc(100vw-4rem),68rem)] sm:max-w-none sm:shadow-2xl"
        onInteractOutside={preventPortaledDismiss}
        onPointerDownOutside={preventPortaledDismiss}
        onFocusOutside={preventPortaledDismiss}
        onEscapeKeyDown={preventGuardedEscapeDismiss}
      >
        <DialogTitle className="sr-only">Settings</DialogTitle>

        <div className="flex min-h-0 min-w-0 flex-1">
          <nav
            aria-label="Settings categories"
            className="flex w-14 shrink-0 flex-col border-r border-border bg-sidebar sm:w-48"
          >
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-3 pb-1">
              {navGroups.map((group, index) => {
                const unavailable =
                  ttsUnavailable &&
                  group.categories.some((category) =>
                    TTS_CATEGORY_IDS.has(category.id)
                  )

                return (
                  <div
                    key={group.label}
                    className={cn(unavailable && "max-sm:hidden")}
                  >
                    {index > 0 ? (
                      <div
                        aria-hidden
                        className="mx-2 my-2 h-px bg-border sm:hidden"
                      />
                    ) : null}
                    <div
                      className={cn(
                        "flex items-center gap-1 px-2.5 pb-1 text-[11px] font-medium text-muted-foreground/60 max-sm:hidden",
                        index > 0 && "pt-4"
                      )}
                    >
                      <span aria-hidden>{group.label}</span>
                      {group.info ? (
                        <NavGroupInfo
                          label={group.label}
                          info={
                            unavailable && group.unavailableInfo
                              ? group.unavailableInfo
                              : group.info
                          }
                        />
                      ) : null}
                    </div>
                    <div className="flex flex-col items-center gap-0.5 sm:items-stretch">
                      {group.categories.map((category) => (
                        <NavRowButton
                          key={category.id}
                          category={category}
                          selected={activeCategory === category.id}
                          disabledReason={
                            ttsUnavailable && TTS_CATEGORY_IDS.has(category.id)
                              ? TTS_UNAVAILABLE_LABEL
                              : undefined
                          }
                          onSelect={() => handleSelect(category)}
                        />
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>

            <BrandFooter
              active={activeCategory === "about"}
              onOpenAbout={() => handleSelect(ABOUT_CATEGORY)}
            />
          </nav>

          <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
            <DialogClose asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="absolute top-2.5 right-2.5 z-10 bg-background/70 shadow-xs backdrop-blur-xs transition-colors hover:bg-background sm:top-3 sm:right-3"
              >
                <XIcon />
                <span className="sr-only">Close</span>
              </Button>
            </DialogClose>

            {activeEntry?.id !== "about" ? (
              <div className="shrink-0 border-b border-border py-3 pr-12 pl-4 sm:py-4 sm:pl-6">
                <h2 className="text-base leading-tight font-semibold sm:text-lg">
                  {activeEntry?.label}
                </h2>
                {activeDescription ? (
                  <p className="mt-0.5 max-w-2xl text-xs leading-snug text-muted-foreground sm:text-[13px]">
                    {activeDescription}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div
              ref={scrollRef}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:px-6 sm:py-5"
            >
              <div
                key={activeCategory}
                className="mx-auto w-full max-w-4xl animate-in duration-150 fade-in-0 slide-in-from-bottom-1 motion-reduce:animate-none"
              >
                <React.Suspense fallback={<SettingsTabFallback />}>
                  {activeCategory === "appearance" && <AppearanceTab />}
                  {activeCategory === "chat" && <ChatTab />}
                  {activeCategory === "users" && <UsersTab />}
                  {activeCategory === "player" && <PlayerTab />}
                  {activeCategory === "highlights" && <HighlightsTab />}
                  {activeCategory === "data" && <DataManagementTab />}
                  {activeCategory === "tts-speech" && <TtsSpeechTab />}
                  {activeCategory === "tts-voices" && <TtsVoicesTab />}
                  {activeCategory === "tts-sounds" && <TtsSoundsTab />}
                  {activeCategory === "tts-commands" && <TtsCommandsTab />}
                  {activeCategory === "changelog" && <ChangelogTab />}
                  {activeCategory === "help" && <HelpTab />}
                  {activeCategory === "about" && <AboutTab />}
                  {IS_DEV && activeCategory === "developer" && DeveloperTab ? (
                    <DeveloperTab />
                  ) : null}
                </React.Suspense>
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
