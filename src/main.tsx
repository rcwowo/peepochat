import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import App from "./App.tsx"
import { ChatOverlayRoot } from "@/components/overlay/chat-overlay-root.tsx"
import { PocketHandoffPage } from "@/pages/pocket-handoff-page.tsx"
import { ThemeProvider } from "@/components/shell/theme-provider.tsx"
import { Toaster } from "@/components/ui/sonner.tsx"
import { isChatOverlayPath } from "@/lib/streaming/overlay-link.ts"
import { getPocketHandoff } from "@/lib/twitch/auth/pocket-handoff.ts"

const pocketHandoff = getPocketHandoff()
const isOverlay = isChatOverlayPath(window.location.pathname)

if (isOverlay) {
  document.documentElement.dataset.overlay = "chat"
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isOverlay ? (
      <ChatOverlayRoot />
    ) : (
      <ThemeProvider>
        {pocketHandoff ? (
          <PocketHandoffPage handoff={pocketHandoff} />
        ) : (
          <>
            <App />
            <Toaster position="top-center" />
          </>
        )}
      </ThemeProvider>
    )}
  </StrictMode>
)
