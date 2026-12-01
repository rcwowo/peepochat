export const OBS_DEFAULT_HOST = "127.0.0.1"
export const OBS_DEFAULT_PORT = 4455
export const OBS_PORT_MIN = 1
export const OBS_PORT_MAX = 65535

export type ObsEndpoint = {
  host: string
  port: number
  password: string
}

const HOST_PATTERN = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/
const IPV6_PATTERN = /^[0-9a-f:.]+$/

export function normalizeObsHost(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
}

export function isValidObsHost(value: string): boolean {
  const host = normalizeObsHost(value)
  if (host.includes(":")) {
    return IPV6_PATTERN.test(host) && canParseObsUrl(host)
  }
  return HOST_PATTERN.test(host) && canParseObsUrl(host)
}

export function isValidObsPort(value: number): boolean {
  return (
    Number.isInteger(value) && value >= OBS_PORT_MIN && value <= OBS_PORT_MAX
  )
}

export function buildObsUrl(host: string, port: number): string {
  const normalized = normalizeObsHost(host)
  const authority = normalized.includes(":") ? `[${normalized}]` : normalized
  return `ws://${authority}:${port}`
}

function canParseObsUrl(host: string): boolean {
  return URL.canParse(buildObsUrl(host, OBS_DEFAULT_PORT))
}

export function obsEndpointsEqual(left: ObsEndpoint, right: ObsEndpoint) {
  return (
    left.host === right.host &&
    left.port === right.port &&
    left.password === right.password
  )
}
