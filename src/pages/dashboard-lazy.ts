import { lazyWithPreload } from "@/lib/lazy-with-preload"

export const AddChannelDialog = lazyWithPreload(() =>
  import("@/components/sidebar/add-channel-dialog").then(
    (module) => module.AddChannelDialog
  )
)

export const CommandPalette = lazyWithPreload(() =>
  import("@/components/shell/command-palette").then(
    (module) => module.CommandPalette
  )
)

export const OnboardingDialog = lazyWithPreload(() =>
  import("@/components/onboarding/onboarding-dialog").then(
    (module) => module.OnboardingDialog
  )
)

export const ChatvoiceImportDialog = lazyWithPreload(() =>
  import("@/components/chatvoice/chatvoice-import-dialog").then(
    (module) => module.ChatvoiceImportDialog
  )
)

export const SettingsDialog = lazyWithPreload(() =>
  import("@/components/settings/settings-dialog").then(
    (module) => module.SettingsDialog
  )
)

export const PlayerPage = lazyWithPreload(() =>
  import("@/pages/player-page").then((module) => module.PlayerPage)
)
