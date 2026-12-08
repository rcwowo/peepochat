import type { SettingsCategory } from "@/components/settings/settings-categories"
import { IS_DEV } from "@/lib/dev/is-dev"
import {
  lazyWithPreload,
  type PreloadableComponent,
} from "@/lib/lazy-with-preload"

type SettingsTabComponent = PreloadableComponent<object>

export const DEFAULT_SETTINGS_CATEGORY: SettingsCategory = "appearance"

export const SETTINGS_TABS: Partial<
  Record<SettingsCategory, SettingsTabComponent>
> = {
  appearance: lazyWithPreload(() =>
    import("@/components/settings/appearance-tab").then(
      (module) => module.AppearanceTab
    )
  ),
  chat: lazyWithPreload(() =>
    import("@/components/settings/chat-tab").then((module) => module.ChatTab)
  ),
  users: lazyWithPreload(() =>
    import("@/components/settings/users-tab").then((module) => module.UsersTab)
  ),
  player: lazyWithPreload(() =>
    import("@/components/settings/player-tab").then(
      (module) => module.PlayerTab
    )
  ),
  highlights: lazyWithPreload(() =>
    import("@/components/settings/highlights-tab").then(
      (module) => module.HighlightsTab
    )
  ),
  data: lazyWithPreload(() =>
    import("@/components/settings/data-management-tab").then(
      (module) => module.DataManagementTab
    )
  ),
  "tts-speech": lazyWithPreload(() =>
    import("@/components/settings/tts/tts-speech-tab").then(
      (module) => module.TtsSpeechTab
    )
  ),
  "tts-voices": lazyWithPreload(() =>
    import("@/components/settings/tts/tts-voices-tab").then(
      (module) => module.TtsVoicesTab
    )
  ),
  "tts-sounds": lazyWithPreload(() =>
    import("@/components/settings/tts/tts-sounds-tab").then(
      (module) => module.TtsSoundsTab
    )
  ),
  "tts-commands": lazyWithPreload(() =>
    import("@/components/settings/tts/tts-commands-tab").then(
      (module) => module.TtsCommandsTab
    )
  ),
  changelog: lazyWithPreload(() =>
    import("@/components/settings/changelog-tab").then(
      (module) => module.ChangelogTab
    )
  ),
  help: lazyWithPreload(() =>
    import("@/components/settings/help-tab").then((module) => module.HelpTab)
  ),
  about: lazyWithPreload(() =>
    import("@/components/settings/about-tab").then((module) => module.AboutTab)
  ),
  ...(IS_DEV
    ? {
        developer: lazyWithPreload(() =>
          import("@/components/settings/developer-tab").then(
            (module) => module.DeveloperTab
          )
        ),
      }
    : {}),
}

export function preloadSettingsTab(category: SettingsCategory) {
  return SETTINGS_TABS[category]?.preload() ?? Promise.resolve()
}
