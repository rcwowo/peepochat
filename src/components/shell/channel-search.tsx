import * as React from "react"
import { SearchIcon } from "lucide-react"

import { AltHint } from "@/components/ui/alt-hint"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type { ChannelSearchIntent } from "@/components/shell/channel-search-dialog"
import { useHotkeyRegistry } from "@/hooks/use-hotkey-registry"
import { getAltHintKey } from "@/lib/hotkeys/alt-hints"
import type { ChatSearchCommittedFilter } from "@/lib/search/chat-search"
import { lazyWithPreload, preloadIntentProps } from "@/lib/lazy-with-preload"

const LazyChannelSearchDialog = lazyWithPreload(() =>
  import("@/components/shell/channel-search-dialog").then(
    (module) => module.ChannelSearchDialog
  )
)

export function ChannelSearch() {
  const [open, setOpen] = React.useState(false)
  const [mounted, setMounted] = React.useState(false)
  const [intent, setIntent] = React.useState<ChannelSearchIntent | null>(null)
  const intentSeqRef = React.useRef(0)
  const openRef = React.useRef(false)
  const { registerSearch } = useHotkeyRegistry()

  React.useEffect(() => {
    openRef.current = open
  }, [open])

  const openDialog = React.useCallback(() => {
    setMounted(true)
    setOpen(true)
  }, [])

  React.useEffect(() => {
    return registerSearch({
      open: (prefill?: string) => {
        if (prefill) {
          intentSeqRef.current += 1
          setIntent({
            id: intentSeqRef.current,
            kind: "prefill",
            text: prefill,
          })
        }
        openDialog()
      },
      openWithFilters: (filters: ChatSearchCommittedFilter[]) => {
        intentSeqRef.current += 1
        setIntent({
          id: intentSeqRef.current,
          kind: "filters",
          filters,
        })
        openDialog()
      },
      close: () => {
        setOpen(false)
      },
      isOpen: () => openRef.current,
    })
  }, [openDialog, registerSearch])

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={openDialog}
            {...preloadIntentProps(LazyChannelSearchDialog.preload)}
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
        <TooltipContent>Search messages</TooltipContent>
      </Tooltip>

      {mounted ? (
        <React.Suspense fallback={null}>
          <LazyChannelSearchDialog
            open={open}
            onOpenChange={setOpen}
            intent={intent}
          />
        </React.Suspense>
      ) : null}
    </>
  )
}
