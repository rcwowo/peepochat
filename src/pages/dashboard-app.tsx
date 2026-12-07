import * as React from "react"
import { toast } from "sonner"
import { SparklesIcon } from "lucide-react"

import { PeepochatProvider } from "@/lib/peepochat/peepochat-provider"
import {
  usePeepochatPlayer,
  usePeepochatSettings,
} from "@/lib/peepochat/peepochat-context"
import {
  hasNewVersion,
  initLastSeenVersion,
  markVersionSeen,
} from "@/lib/changelog"
import { useChannelSidebarVisibility } from "@/hooks/use-channel-sidebar-visibility"
import { useAltHints } from "@/hooks/use-alt-hints"
import { useAppHotkeys } from "@/hooks/use-app-hotkeys"
import { HotkeyRegistryProvider } from "@/lib/hotkeys/hotkey-registry"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { AppHeader } from "@/components/shell/app-header"
import { ChannelSidebar } from "@/components/sidebar/channel-sidebar"
import { Spinner } from "@/components/ui/spinner"
import {
  captureChatvoiceImportLink,
  clearChatvoiceImportPending,
} from "@/lib/chatvoice/chatvoice-link"
import type { SettingsCategory } from "@/components/settings/settings-categories"
import { shouldPreventSettingsDismiss } from "@/lib/settings/settings-portaled-layers"
import { ChatPage } from "@/pages/chat-page"
import { TtsSidebar } from "@/components/tts/tts-sidebar"
import { TtsProvider } from "@/lib/tts/tts-provider"
import { cn } from "@/lib/utils"

const AddChannelDialog = React.lazy(async () => {
  const module = await import("@/components/sidebar/add-channel-dialog")
  return { default: module.AddChannelDialog }
})
const CommandPalette = React.lazy(async () => {
  const module = await import("@/components/shell/command-palette")
  return { default: module.CommandPalette }
})
const OnboardingDialog = React.lazy(async () => {
  const module = await import("@/components/onboarding/onboarding-dialog")
  return { default: module.OnboardingDialog }
})
const ChatvoiceImportDialog = React.lazy(async () => {
  const module = await import("@/components/chatvoice/chatvoice-import-dialog")
  return { default: module.ChatvoiceImportDialog }
})
const SettingsDialog = React.lazy(async () => {
  const module = await import("@/components/settings/settings-dialog")
  return { default: module.SettingsDialog }
})
const PlayerPage = React.lazy(async () => {
  const module = await import("@/pages/player-page")
  return { default: module.PlayerPage }
})

function DashboardLayout() {
  const { ready, needsOnboarding, completeOnboarding } = usePeepochatSettings()
  const { watchedChannelLogins, playerViewActive } = usePeepochatPlayer()
  const { channelSidebarVisible, toggleChannelSidebar } =
    useChannelSidebarVisibility()
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [settingsMounted, setSettingsMounted] = React.useState(false)
  const [settingsInitialCategory, setSettingsInitialCategory] = React.useState<
    SettingsCategory | undefined
  >(undefined)
  const [addChannelOpen, setAddChannelOpen] = React.useState(false)
  const [addChannelMounted, setAddChannelMounted] = React.useState(false)
  const [notificationsOpen, setNotificationsOpen] = React.useState(false)
  const [commandPaletteOpen, setCommandPaletteOpen] = React.useState(false)
  const [commandPaletteMounted, setCommandPaletteMounted] =
    React.useState(false)
  const [chatvoiceImportPending, setChatvoiceImportPending] = React.useState(
    captureChatvoiceImportLink
  )
  const handleChatvoiceImportHandled = React.useCallback(() => {
    clearChatvoiceImportPending()
    setChatvoiceImportPending(false)
  }, [])

  const openSettings = React.useCallback(() => {
    setSettingsInitialCategory(undefined)
    setNotificationsOpen(false)
    setSettingsMounted(true)
    setSettingsOpen(true)
  }, [])
  const toggleSettings = React.useCallback(() => {
    if (settingsOpen) {
      setSettingsOpen(false)
      return
    }
    openSettings()
  }, [openSettings, settingsOpen])
  const openAddChannel = React.useCallback(() => {
    setAddChannelMounted(true)
    setAddChannelOpen(true)
  }, [])
  const toggleAddChannel = React.useCallback(() => {
    setAddChannelMounted(true)
    setAddChannelOpen((open) => !open)
  }, [])
  const handleNotificationsOpenChange = React.useCallback((open: boolean) => {
    if (open) {
      setSettingsOpen(false)
    }
    setNotificationsOpen(open)
  }, [])
  const toggleNotifications = React.useCallback(() => {
    handleNotificationsOpenChange(!notificationsOpen)
  }, [handleNotificationsOpenChange, notificationsOpen])
  const toggleCommandPalette = React.useCallback(() => {
    setCommandPaletteMounted(true)
    setCommandPaletteOpen((open) => !open)
  }, [])
  const openSettingsCategory = React.useCallback(
    (category?: SettingsCategory) => {
      setSettingsInitialCategory(category)
      setNotificationsOpen(false)
      setSettingsMounted(true)
      setSettingsOpen(true)
    },
    []
  )
  const openNotifications = React.useCallback(() => {
    handleNotificationsOpenChange(true)
  }, [handleNotificationsOpenChange])

  useAppHotkeys({
    enabled: ready && !needsOnboarding,
    settingsOpen,
    addChannelOpen,
    notificationsOpen,
    toggleCommandPalette,
    toggleSettings,
    toggleAddChannel,
    toggleNotifications,
    toggleSidebar: toggleChannelSidebar,
  })
  useAltHints(ready && !needsOnboarding)

  React.useEffect(() => {
    if (!ready || needsOnboarding) return

    if (hasNewVersion()) {
      toast("Peepochat has been updated since your last visit!", {
        icon: <SparklesIcon className="size-4" />,
        duration: 10_000,
        action: {
          label: "What's new",
          onClick: () => {
            setSettingsInitialCategory("changelog")
            setNotificationsOpen(false)
            setSettingsMounted(true)
            setSettingsOpen(true)
            markVersionSeen()
          },
        },
        onDismiss: () => markVersionSeen(),
      })
    }
  }, [ready, needsOnboarding])

  if (!ready) {
    return <div className="min-h-svh bg-background" />
  }

  if (needsOnboarding) {
    return (
      <div className="min-h-svh bg-background">
        <React.Suspense
          fallback={
            <div className="flex min-h-svh items-center justify-center bg-background">
              <Spinner
                className="size-5 text-muted-foreground"
                aria-label="Loading onboarding"
              />
            </div>
          }
        >
          <OnboardingDialog
            open
            chatvoiceImport={chatvoiceImportPending}
            onChatvoiceImportHandled={handleChatvoiceImportHandled}
            onComplete={() => {
              initLastSeenVersion()
              completeOnboarding()
            }}
          />
        </React.Suspense>
      </div>
    )
  }

  return (
    <SidebarProvider
      open={false}
      onOpenChange={() => {}}
      className="relative flex h-svh w-full flex-row"
      style={{ "--sidebar-width-icon": "4.375rem" } as React.CSSProperties}
    >
      {channelSidebarVisible ? (
        <ChannelSidebar onAddChannel={openAddChannel} />
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <AppHeader
          onSettingsClick={openSettings}
          channelSidebarVisible={channelSidebarVisible}
          onChannelSidebarToggle={toggleChannelSidebar}
          notificationsOpen={notificationsOpen}
          onNotificationsOpenChange={handleNotificationsOpenChange}
        />
        <SidebarInset className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--chat-background)]">
          <div
            className={cn(
              "absolute inset-0 flex min-h-0 min-w-0",
              playerViewActive
                ? "pointer-events-none z-0 opacity-0"
                : "z-10 opacity-100"
            )}
            aria-hidden={playerViewActive}
            inert={playerViewActive}
          >
            <ChatPage active={!playerViewActive} />
          </div>
          {watchedChannelLogins.length > 0 ? (
            <div
              className={cn(
                "absolute inset-0 flex min-h-0 min-w-0",
                playerViewActive
                  ? "z-10 opacity-100"
                  : "pointer-events-none z-0 opacity-0"
              )}
              aria-hidden={!playerViewActive}
              inert={!playerViewActive}
            >
              <React.Suspense
                fallback={
                  <div className="flex flex-1 items-center justify-center bg-background">
                    <Spinner
                      className="size-5 text-muted-foreground"
                      aria-label="Loading player"
                    />
                  </div>
                }
              >
                <PlayerPage />
              </React.Suspense>
            </div>
          ) : null}
        </SidebarInset>
      </div>
      <TtsSidebar />
      {settingsOpen && (
        <button
          type="button"
          aria-label="Close panel"
          className="absolute inset-0 z-50 hidden cursor-default border-0 bg-black/55 sm:block"
          onPointerDown={() => {
            if (shouldPreventSettingsDismiss(null)) {
              return
            }

            setSettingsOpen(false)
          }}
        />
      )}
      {settingsMounted ? (
        <React.Suspense fallback={null}>
          <SettingsDialog
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            initialCategory={settingsInitialCategory}
          />
        </React.Suspense>
      ) : null}
      {addChannelMounted ? (
        <React.Suspense fallback={null}>
          <AddChannelDialog
            open={addChannelOpen}
            onOpenChange={setAddChannelOpen}
          />
        </React.Suspense>
      ) : null}
      {chatvoiceImportPending ? (
        <React.Suspense fallback={null}>
          <ChatvoiceImportDialog
            open={chatvoiceImportPending}
            onOpenChange={(open) => {
              if (!open) handleChatvoiceImportHandled()
            }}
          />
        </React.Suspense>
      ) : null}
      {commandPaletteMounted ? (
        <React.Suspense fallback={null}>
          <CommandPalette
            open={commandPaletteOpen}
            onOpenChange={setCommandPaletteOpen}
            channelSidebarVisible={channelSidebarVisible}
            onToggleChannelSidebar={toggleChannelSidebar}
            onOpenSettings={openSettingsCategory}
            onOpenAddChannel={openAddChannel}
            onOpenNotifications={openNotifications}
          />
        </React.Suspense>
      ) : null}
    </SidebarProvider>
  )
}

export function DashboardApp() {
  return (
    <PeepochatProvider>
      <TtsProvider>
        <HotkeyRegistryProvider>
          <DashboardLayout />
        </HotkeyRegistryProvider>
      </TtsProvider>
    </PeepochatProvider>
  )
}
