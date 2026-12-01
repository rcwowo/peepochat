import {
  isValidObsHost,
  isValidObsPort,
  normalizeObsHost,
  type ObsEndpoint,
} from "@/lib/obs/obs-endpoint"

export const CHAT_OVERLAY_PATH = "/overlay/chat"

export function isChatOverlayPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === CHAT_OVERLAY_PATH
}

export function buildChatOverlayLink(
  origin: string,
  endpoint: ObsEndpoint
): string {
  const params = new URLSearchParams({
    host: endpoint.host,
    port: String(endpoint.port),
  })
  if (endpoint.password) {
    params.set("password", endpoint.password)
  }
  return `${origin}${CHAT_OVERLAY_PATH}#${params.toString()}`
}

export function parseChatOverlayHash(hash: string): ObsEndpoint | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""))
  const host = normalizeObsHost(params.get("host") ?? "")
  const port = Number(params.get("port") ?? "")
  if (!isValidObsHost(host) || !isValidObsPort(port)) {
    return null
  }
  return { host, port, password: params.get("password") ?? "" }
}
