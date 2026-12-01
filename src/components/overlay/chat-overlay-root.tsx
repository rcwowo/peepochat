import * as React from "react"

const ChatOverlayPage = React.lazy(() =>
  import("@/pages/chat-overlay-page").then((module) => ({
    default: module.ChatOverlayPage,
  }))
)

export function ChatOverlayRoot() {
  return (
    <React.Suspense fallback={null}>
      <ChatOverlayPage />
    </React.Suspense>
  )
}
