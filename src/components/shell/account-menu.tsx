import * as React from "react"
import { CableIcon, LogOutIcon, UserIcon } from "lucide-react"

import { ObsStatusDot } from "@/components/shell/obs-status-dot"
import { fetchIvrTwitchUserProfile } from "@/lib/ivr/ivr-api"
import { usePeepochatSettings } from "@/lib/peepochat/peepochat-context"
import { getObsStatusLabel } from "@/lib/streaming/obs-status-label"
import { useStreaming } from "@/lib/streaming/streaming-context"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Separator } from "@/components/ui/separator"

export function AccountMenu({
  onOpenObsSettings,
}: {
  onOpenObsSettings: () => void
}) {
  const { account, oauthBusy, isOAuthConfigured, loginWithTwitch, logout } =
    usePeepochatSettings()
  const { status: obsStatus } = useStreaming()
  const openingSettingsRef = React.useRef(false)

  const [open, setOpen] = React.useState(false)
  const [bannerImageUrl, setBannerImageUrl] = React.useState("")

  React.useEffect(() => {
    if (!open || !account) {
      return
    }

    let cancelled = false
    void fetchIvrTwitchUserProfile({ userLogin: account.login })
      .then((profile) => {
        if (!cancelled) {
          setBannerImageUrl(profile?.bannerImageUrl ?? "")
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBannerImageUrl("")
        }
      })

    return () => {
      cancelled = true
    }
  }, [open, account])

  const handleLogout = () => {
    logout()
    setOpen(false)
  }

  const handleOpenObsSettings = () => {
    openingSettingsRef.current = true
    setOpen(false)
    onOpenObsSettings()
  }

  if (!account) {
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={loginWithTwitch}
        disabled={oauthBusy || !isOAuthConfigured}
      >
        <UserIcon className="size-3.5" />
        Sign in with Twitch
      </Button>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={oauthBusy}
          className="flex h-7 cursor-pointer items-center gap-1.5 border border-border px-1.5 text-sm"
        >
          <img
            src={account.profileImageUrl}
            alt=""
            className="size-5 shrink-0 rounded-full object-cover"
          />
          <span className="hidden max-w-32 truncate font-medium sm:inline">
            {account.displayName}
          </span>
          <ObsStatusDot labelled />
        </Button>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        side="bottom"
        sideOffset={8}
        className="w-80 overflow-hidden p-0"
        onCloseAutoFocus={(event) => {
          if (openingSettingsRef.current) {
            openingSettingsRef.current = false
            event.preventDefault()
          }
        }}
      >
        <div className="relative h-32 overflow-hidden bg-muted">
          {bannerImageUrl ? (
            <img
              src={bannerImageUrl}
              alt=""
              className="size-full object-cover brightness-[0.50] saturate-95"
            />
          ) : (
            <div className="size-full bg-linear-to-br from-primary/40 via-primary/20 to-background" />
          )}

          <div
            className="pointer-events-none absolute inset-0 bg-black/15"
            aria-hidden
          />
          <div
            className="pointer-events-none absolute inset-0 bg-linear-to-b from-transparent via-black/20 to-popover"
            aria-hidden
          />

          <div className="absolute inset-x-0 bottom-0 flex items-center gap-3 px-4 pb-3">
            <img
              src={account.profileImageUrl}
              alt=""
              className="size-14 shrink-0 rounded-full border-2 border-popover/90 object-cover shadow-sm"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-base font-semibold text-foreground">
                {account.displayName}
              </div>
              <div className="truncate font-mono text-xs text-muted-foreground">
                ID {account.id}
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-2 px-4 py-3">
          <Separator className="mb-3" />

          <Button
            variant="outline"
            size="sm"
            className="w-full justify-start"
            onClick={handleOpenObsSettings}
          >
            <CableIcon className="size-3.5" />
            OBS
            <span className="ml-auto flex min-w-0 items-center gap-1.5 font-normal text-muted-foreground">
              <ObsStatusDot />
              <span className="truncate">{getObsStatusLabel(obsStatus)}</span>
            </span>
          </Button>

          <Button
            variant="outline"
            size="sm"
            className="w-full justify-start"
            onClick={handleLogout}
          >
            <LogOutIcon className="size-3.5" />
            Log out
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
