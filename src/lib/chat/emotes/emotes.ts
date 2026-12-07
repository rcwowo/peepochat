import { devLoggedFetch } from "@/lib/dev-logger"
import { isSevenTvZeroWidthEmote } from "@/lib/seventv/emotes"
import { normalizeChannelLogin } from "@/lib/twitch/channel/channel"
import type { SevenTvActiveEmote } from "@/lib/seventv/event-api"
import {
  DEFAULT_CHEERMOTE_CATALOG,
  hydrateCheermotes,
  type CheermoteCatalog,
} from "@/lib/twitch/emotes/cheermotes"
import type {
  TwitchChatGif,
  TwitchEmote,
  TwitchEmoteProvider,
  TwitchSystemMessage,
} from "@/lib/twitch/chat/chat"

export type EmoteCatalogEntry = {
  id: string
  code: string
  provider: TwitchEmoteProvider
  imageUrl: string
  aliases?: string[]
  ownerId?: string
  ownerName?: string
  ownerLogin?: string
  /** 7TV emote flags bitmask (e.g. zero-width). */
  seventvFlags?: number
  /** 7TV listed status; omitted or true when listed. */
  listed?: boolean
}

export type ThirdPartyEmoteCatalog = Map<string, EmoteCatalogEntry>

export type ThirdPartyProviderEmotes = {
  channel: EmoteCatalogEntry[]
  global: EmoteCatalogEntry[]
}

export type ThirdPartyEmoteSets = Record<
  Exclude<TwitchEmoteProvider, "twitch">,
  ThirdPartyProviderEmotes
>

export type ThirdPartyEmoteFetchOptions = {
  bttvEnabled: boolean
  ffzEnabled: boolean
  seventvEnabled: boolean
  showUnlistedEmotes: boolean
}

export type SeventvEmoteRenderOptions = {
  zeroWidthEnabled: boolean
}

const defaultThirdPartyEmoteFetchOptions: ThirdPartyEmoteFetchOptions = {
  bttvEnabled: true,
  ffzEnabled: true,
  seventvEnabled: true,
  showUnlistedEmotes: true,
}

const defaultSeventvEmoteRenderOptions: SeventvEmoteRenderOptions = {
  zeroWidthEnabled: true,
}

let thirdPartyEmoteFetchOptions: ThirdPartyEmoteFetchOptions =
  defaultThirdPartyEmoteFetchOptions

let seventvEmoteRenderOptions: SeventvEmoteRenderOptions =
  defaultSeventvEmoteRenderOptions

type ThirdPartyProviderId = Exclude<TwitchEmoteProvider, "twitch">

type ThirdPartyGlobalEmotes = Record<ThirdPartyProviderId, EmoteCatalogEntry[]>

type ThirdPartyRoomEmotes = Record<ThirdPartyProviderId, EmoteCatalogEntry[]>

type ProviderCacheEntry =
  | { status: "ok"; emotes: EmoteCatalogEntry[] }
  | { status: "failed"; failedAt: number }

type ProviderLoadResult = {
  ok: boolean
  emotes: EmoteCatalogEntry[]
}

export const THIRD_PARTY_NEGATIVE_TTL_MS = 30_000

const roomProviderCache = new Map<
  string,
  Map<ThirdPartyProviderId, ProviderCacheEntry>
>()
const roomProviderInflight = new Map<
  string,
  Map<ThirdPartyProviderId, Promise<ProviderLoadResult>>
>()
const roomSevenTvBindings = new Map<string, SevenTvRoomBinding>()
const roomSevenTvSetRequestSeq = new Map<string, number>()
const sevenTvEmoteSetRooms = new Map<string, Set<string>>()
const sevenTvUserRooms = new Map<string, Set<string>>()
const globalProviderCache = new Map<ThirdPartyProviderId, ProviderCacheEntry>()
const globalProviderInflight = new Map<
  ThirdPartyProviderId,
  Promise<ProviderLoadResult>
>()
let globalOptionsKey: string | null = null

export type SevenTvRoomBinding = {
  emoteSetId: string
  seventvUserId: string
  twitchConnectionIndex: number
}

export function setThirdPartyEmoteFetchOptions(
  options: ThirdPartyEmoteFetchOptions
) {
  const previousKey = thirdPartyOptionsKey()
  thirdPartyEmoteFetchOptions = options
  if (thirdPartyOptionsKey() !== previousKey) {
    clearThirdPartyEmoteCache()
  }
}

export function setSeventvEmoteRenderOptions(
  options: SeventvEmoteRenderOptions
) {
  seventvEmoteRenderOptions = options
}

/** Drop cached third-party fetches (all rooms, or one room). */
export function clearThirdPartyEmoteCache(roomId?: string) {
  if (roomId) {
    roomProviderCache.delete(roomId)
    roomProviderInflight.delete(roomId)
    roomSevenTvSetRequestSeq.delete(roomId)
    clearSevenTvRoomBinding(roomId)
    return
  }

  roomProviderCache.clear()
  roomProviderInflight.clear()
  roomSevenTvSetRequestSeq.clear()
  clearAllSevenTvRoomBindings()
  globalProviderCache.clear()
  globalProviderInflight.clear()
  globalOptionsKey = null
}

function getRoomSevenTvEmotes(roomId: string): EmoteCatalogEntry[] | null {
  const entry = roomProviderCache.get(roomId)?.get("7tv")
  if (!entry || entry.status !== "ok") {
    return null
  }
  return entry.emotes
}

function setRoomSevenTvEmotes(roomId: string, emotes: EmoteCatalogEntry[]) {
  let providers = roomProviderCache.get(roomId)
  if (!providers) {
    providers = new Map()
    roomProviderCache.set(roomId, providers)
  }
  providers.set("7tv", { status: "ok", emotes })
}

export function getSevenTvRoomBinding(
  roomId: string
): SevenTvRoomBinding | null {
  return roomSevenTvBindings.get(roomId) ?? null
}

export function getRoomIdsForSevenTvEmoteSet(emoteSetId: string): string[] {
  return [...(sevenTvEmoteSetRooms.get(emoteSetId) ?? [])]
}

export function getRoomIdsForSevenTvUser(userId: string): string[] {
  return [...(sevenTvUserRooms.get(userId) ?? [])]
}

export function applySevenTvChannelEmoteAdd(
  roomId: string,
  raw: SevenTvActiveEmote
): EmoteCatalogEntry | null {
  const current = getRoomSevenTvEmotes(roomId)
  if (!current) return null

  const entry = mapSevenTvEmote(raw)
  if (!entry) return null
  if (
    !thirdPartyEmoteFetchOptions.showUnlistedEmotes &&
    entry.listed === false
  ) {
    return null
  }

  const nextChannel = [
    ...current.filter((emote) => emote.id !== entry.id),
    entry,
  ]
  setRoomSevenTvEmotes(roomId, nextChannel)
  return entry
}

export function applySevenTvChannelEmoteRemove(
  roomId: string,
  emoteId: string
): EmoteCatalogEntry | null {
  const current = getRoomSevenTvEmotes(roomId)
  if (!current) return null

  const existing = current.find((emote) => emote.id === emoteId) ?? null
  if (!existing) return null

  setRoomSevenTvEmotes(
    roomId,
    current.filter((emote) => emote.id !== emoteId)
  )
  return existing
}

export function applySevenTvChannelEmoteRename(
  roomId: string,
  emoteId: string,
  newName: string
): { previous: EmoteCatalogEntry; next: EmoteCatalogEntry } | null {
  const current = getRoomSevenTvEmotes(roomId)
  if (!current) return null

  const index = current.findIndex((emote) => emote.id === emoteId)
  if (index < 0) return null

  const previous = current[index]!
  if (previous.code === newName) {
    return null
  }

  const next: EmoteCatalogEntry = { ...previous, code: newName }
  const nextChannel = [...current]
  nextChannel[index] = next
  setRoomSevenTvEmotes(roomId, nextChannel)
  return { previous, next }
}

export async function replaceSevenTvChannelEmotesFromSet(
  roomId: string,
  emoteSetId: string
): Promise<{ emotes: EmoteCatalogEntry[]; setName: string } | null> {
  if (!getRoomSevenTvEmotes(roomId)) return null

  const requestSeq = (roomSevenTvSetRequestSeq.get(roomId) ?? 0) + 1
  roomSevenTvSetRequestSeq.set(roomId, requestSeq)

  const response = await fetchJson<SevenTvEmoteSet>(
    `https://7tv.io/v3/emote-sets/${encodeURIComponent(emoteSetId)}`
  )

  if (
    roomSevenTvSetRequestSeq.get(roomId) !== requestSeq ||
    !getRoomSevenTvEmotes(roomId)
  ) {
    return null
  }

  const emotes = compactSevenTvEmotes(
    (response.emotes ?? []).map((emote) => mapSevenTvEmote(emote))
  )
  setRoomSevenTvEmotes(roomId, emotes)

  const binding = roomSevenTvBindings.get(roomId)
  if (binding) {
    setSevenTvRoomBinding(roomId, {
      ...binding,
      emoteSetId,
    })
  }

  return {
    emotes,
    setName: response.name?.trim() || "emote set",
  }
}

function thirdPartyOptionsKey() {
  const { bttvEnabled, ffzEnabled, seventvEnabled, showUnlistedEmotes } =
    thirdPartyEmoteFetchOptions
  return `${bttvEnabled}:${ffzEnabled}:${seventvEnabled}:${showUnlistedEmotes}`
}

type BetterTtvEmote = {
  id: string
  code: string
  imageType?: string
  userId?: string
  user?: {
    name?: string
    displayName?: string
  }
}

type BetterTtvUserResponse = {
  id?: string
  channelEmotes?: BetterTtvEmote[]
  sharedEmotes?: BetterTtvEmote[]
}

type FrankerFaceZEmote = {
  id: number
  name: string
  urls?: Record<string, string>
  animated?: Record<string, string>
  owner?: {
    name?: string
    display_name?: string
  }
}

type FrankerFaceZSet = {
  emoticons?: FrankerFaceZEmote[]
}

type FrankerFaceZGlobalResponse = {
  default_sets?: number[]
  sets?: Record<string, FrankerFaceZSet>
}

type FrankerFaceZRoomResponse = {
  sets?: Record<string, FrankerFaceZSet>
}

type SevenTvFile = {
  name: string
}

type SevenTvHost = {
  url: string
  files?: SevenTvFile[]
}

type SevenTvEmoteData = {
  host?: SevenTvHost
  alias?: string[]
  flags?: number
  listed?: boolean
  owner?: {
    display_name?: string
    username?: string
    connections?: Array<{
      platform?: string
      username?: string
      display_name?: string
    }>
  }
}

type SevenTvEmote = {
  id: string
  name: string
  data?: SevenTvEmoteData
}

type SevenTvEmoteSet = {
  id?: string
  name?: string
  emotes?: SevenTvEmote[]
}

type SevenTvUserResponse = {
  emote_set?: SevenTvEmoteSet
  user?: {
    id?: string
    connections?: Array<{
      platform?: string
      id?: string
    }>
  }
}

type TextRange = {
  start: number
  end: number
}

const PROVIDER_PRIORITY: Array<Exclude<TwitchEmoteProvider, "twitch">> = [
  "7tv",
  "bttv",
  "ffz",
]

const THIRD_PARTY_EMOTE_FETCH_TIMEOUT_MS = 10_000

const EMPTY_THIRD_PARTY_GLOBAL_EMOTES: ThirdPartyGlobalEmotes = {
  bttv: [],
  ffz: [],
  "7tv": [],
}

const EMPTY_THIRD_PARTY_ROOM_EMOTES: ThirdPartyRoomEmotes = {
  bttv: [],
  ffz: [],
  "7tv": [],
}

export function createEmptyEmoteCatalog(): ThirdPartyEmoteCatalog {
  return new Map()
}

function isActiveFailure(entry: ProviderCacheEntry | undefined): boolean {
  return (
    entry !== undefined &&
    entry.status === "failed" &&
    Date.now() - entry.failedAt < THIRD_PARTY_NEGATIVE_TTL_MS
  )
}

function getOrCreateRoomProviderMap<T>(
  map: Map<string, Map<ThirdPartyProviderId, T>>,
  roomId: string
): Map<ThirdPartyProviderId, T> {
  let providers = map.get(roomId)
  if (!providers) {
    providers = new Map()
    map.set(roomId, providers)
  }
  return providers
}

function loadProviderWithNegativeCache({
  cache,
  inflight,
  provider,
  fetcher,
  isCurrent,
}: {
  cache: Map<ThirdPartyProviderId, ProviderCacheEntry>
  inflight: Map<ThirdPartyProviderId, Promise<ProviderLoadResult>>
  provider: ThirdPartyProviderId
  fetcher: () => Promise<EmoteCatalogEntry[]>
  isCurrent: () => boolean
}): Promise<ProviderLoadResult> {
  const cached = cache.get(provider)
  if (cached?.status === "ok") {
    return Promise.resolve({ ok: true, emotes: cached.emotes })
  }
  if (isActiveFailure(cached)) {
    return Promise.resolve({ ok: false, emotes: [] })
  }

  const pending = inflight.get(provider)
  if (pending) {
    return pending
  }

  const request = fetcher()
    .then((emotes): ProviderLoadResult => {
      if (isCurrent()) {
        cache.set(provider, { status: "ok", emotes })
      }
      return { ok: true, emotes }
    })
    .catch((): ProviderLoadResult => {
      if (isCurrent() && cache.get(provider)?.status !== "ok") {
        cache.set(provider, { status: "failed", failedAt: Date.now() })
      }
      return { ok: false, emotes: [] }
    })
    .finally(() => {
      if (inflight.get(provider) === request) {
        inflight.delete(provider)
      }
    })

  inflight.set(provider, request)
  return request
}

async function loadThirdPartyGlobalEmotes(
  onPartial?: (global: ThirdPartyGlobalEmotes) => void
): Promise<{ emotes: ThirdPartyGlobalEmotes; complete: boolean }> {
  const optionsKey = thirdPartyOptionsKey()

  if (globalOptionsKey !== optionsKey) {
    globalProviderCache.clear()
    globalProviderInflight.clear()
    globalOptionsKey = optionsKey
  }

  const { bttvEnabled, ffzEnabled, seventvEnabled } =
    thirdPartyEmoteFetchOptions

  const result: ThirdPartyGlobalEmotes = {
    bttv:
      bttvEnabled && globalProviderCache.get("bttv")?.status === "ok"
        ? (
            globalProviderCache.get("bttv") as {
              status: "ok"
              emotes: EmoteCatalogEntry[]
            }
          ).emotes
        : [],
    ffz:
      ffzEnabled && globalProviderCache.get("ffz")?.status === "ok"
        ? (
            globalProviderCache.get("ffz") as {
              status: "ok"
              emotes: EmoteCatalogEntry[]
            }
          ).emotes
        : [],
    "7tv":
      seventvEnabled && globalProviderCache.get("7tv")?.status === "ok"
        ? (
            globalProviderCache.get("7tv") as {
              status: "ok"
              emotes: EmoteCatalogEntry[]
            }
          ).emotes
        : [],
  }

  const emitPartial = () => {
    onPartial?.({
      bttv: result.bttv,
      ffz: result.ffz,
      "7tv": result["7tv"],
    })
  }

  if (
    result.bttv.length > 0 ||
    result.ffz.length > 0 ||
    result["7tv"].length > 0
  ) {
    emitPartial()
  }

  const providers: Array<{
    id: ThirdPartyProviderId
    enabled: boolean
    fetcher: () => Promise<EmoteCatalogEntry[]>
  }> = [
    { id: "bttv", enabled: bttvEnabled, fetcher: fetchBetterTtvGlobalEmotes },
    { id: "ffz", enabled: ffzEnabled, fetcher: fetchFrankerFaceZGlobalEmotes },
    { id: "7tv", enabled: seventvEnabled, fetcher: fetchSevenTvGlobalEmotes },
  ]

  let complete = true
  const tasks = providers
    .filter((entry) => entry.enabled)
    .map((entry) =>
      loadProviderWithNegativeCache({
        cache: globalProviderCache,
        inflight: globalProviderInflight,
        provider: entry.id,
        fetcher: entry.fetcher,
        isCurrent: () => globalOptionsKey === optionsKey,
      }).then((outcome) => {
        if (!outcome.ok) {
          complete = false
          return
        }
        result[entry.id] = outcome.emotes
        emitPartial()
      })
    )

  await Promise.all(tasks)

  return {
    emotes: {
      bttv: result.bttv,
      ffz: result.ffz,
      "7tv": result["7tv"],
    },
    complete,
  }
}

async function loadThirdPartyRoomEmotes(
  roomId: string,
  channelLogin: string,
  onPartial?: (room: ThirdPartyRoomEmotes) => void
): Promise<{ emotes: ThirdPartyRoomEmotes; complete: boolean }> {
  const { bttvEnabled, ffzEnabled, seventvEnabled } =
    thirdPartyEmoteFetchOptions
  const optionsKey = thirdPartyOptionsKey()

  const cache = getOrCreateRoomProviderMap(roomProviderCache, roomId)
  const inflight = getOrCreateRoomProviderMap(roomProviderInflight, roomId)

  const readCached = (id: ThirdPartyProviderId): EmoteCatalogEntry[] => {
    const entry = cache.get(id)
    return entry?.status === "ok" ? entry.emotes : []
  }

  const result: ThirdPartyRoomEmotes = {
    bttv: bttvEnabled ? readCached("bttv") : [],
    ffz: ffzEnabled ? readCached("ffz") : [],
    "7tv": seventvEnabled ? readCached("7tv") : [],
  }

  const emitPartial = () => {
    onPartial?.({
      bttv: result.bttv,
      ffz: result.ffz,
      "7tv": result["7tv"],
    })
  }

  if (
    result.bttv.length > 0 ||
    result.ffz.length > 0 ||
    result["7tv"].length > 0
  ) {
    emitPartial()
  }

  const providers: Array<{
    id: ThirdPartyProviderId
    enabled: boolean
    fetcher: () => Promise<EmoteCatalogEntry[]>
  }> = [
    {
      id: "bttv",
      enabled: bttvEnabled,
      fetcher: () => fetchBetterTtvRoomEmotes(roomId, channelLogin),
    },
    {
      id: "ffz",
      enabled: ffzEnabled,
      fetcher: () => fetchFrankerFaceZRoomEmotes(roomId),
    },
    {
      id: "7tv",
      enabled: seventvEnabled,
      fetcher: () => fetchSevenTvRoomEmotes(roomId),
    },
  ]

  let complete = true
  const tasks = providers
    .filter((entry) => entry.enabled)
    .map((entry) =>
      loadProviderWithNegativeCache({
        cache,
        inflight,
        provider: entry.id,
        fetcher: entry.fetcher,
        isCurrent: () =>
          roomProviderCache.get(roomId) === cache &&
          thirdPartyOptionsKey() === optionsKey,
      }).then((outcome) => {
        if (!outcome.ok) {
          complete = false
          return
        }
        result[entry.id] = outcome.emotes
        emitPartial()
      })
    )

  await Promise.all(tasks)

  return {
    emotes: {
      bttv: result.bttv,
      ffz: result.ffz,
      "7tv": result["7tv"],
    },
    complete,
  }
}

function mergeThirdPartySets(
  global: ThirdPartyGlobalEmotes,
  room: ThirdPartyRoomEmotes
): ThirdPartyEmoteSets {
  return {
    bttv: { channel: room.bttv, global: global.bttv },
    ffz: { channel: room.ffz, global: global.ffz },
    "7tv": { channel: room["7tv"], global: global["7tv"] },
  }
}

export async function getThirdPartyEmoteSetsWithStatus(
  roomId: string,
  channelLogin: string,
  onPartial?: (sets: ThirdPartyEmoteSets) => void
): Promise<{ sets: ThirdPartyEmoteSets; complete: boolean }> {
  let global = EMPTY_THIRD_PARTY_GLOBAL_EMOTES
  let room = EMPTY_THIRD_PARTY_ROOM_EMOTES

  const emitPartial = () => {
    onPartial?.(mergeThirdPartySets(global, room))
  }

  const [globalResult, roomResult] = await Promise.all([
    loadThirdPartyGlobalEmotes((partialGlobal) => {
      global = partialGlobal
      emitPartial()
    }),
    loadThirdPartyRoomEmotes(roomId, channelLogin, (partialRoom) => {
      room = partialRoom
      emitPartial()
    }),
  ])

  return {
    sets: mergeThirdPartySets(globalResult.emotes, roomResult.emotes),
    complete: globalResult.complete && roomResult.complete,
  }
}

/** Global emotes fetched once per session; room emotes once per broadcaster. */
export async function getThirdPartyEmoteSets(
  roomId: string,
  channelLogin: string,
  onPartial?: (sets: ThirdPartyEmoteSets) => void
): Promise<ThirdPartyEmoteSets> {
  const { sets } = await getThirdPartyEmoteSetsWithStatus(
    roomId,
    channelLogin,
    onPartial
  )
  return sets
}

export function buildThirdPartyEmoteCatalog(
  sets: ThirdPartyEmoteSets
): ThirdPartyEmoteCatalog {
  const catalog = createEmptyEmoteCatalog()

  for (const provider of PROVIDER_PRIORITY) {
    for (const entry of [...sets[provider].channel, ...sets[provider].global]) {
      if (!catalog.has(entry.code)) {
        catalog.set(entry.code, entry)
      }
    }
  }

  return catalog
}

export type TwitchEmoteHydration = {
  byCode: Map<string, EmoteCatalogEntry>
  byId: Map<string, EmoteCatalogEntry>
  cheermotes?: CheermoteCatalog
}

function emotesEqual(left: TwitchEmote[], right: TwitchEmote[]): boolean {
  if (left.length !== right.length) {
    return false
  }

  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!
    const b = right[index]!
    if (
      a.id !== b.id ||
      a.code !== b.code ||
      a.provider !== b.provider ||
      a.imageUrl !== b.imageUrl ||
      a.start !== b.start ||
      a.end !== b.end ||
      a.cheermote?.amount !== b.cheermote?.amount ||
      a.cheermote?.color !== b.cheermote?.color ||
      a.cheermote?.prefix !== b.cheermote?.prefix ||
      !overlaysEqual(a.overlays, b.overlays)
    ) {
      return false
    }
  }

  return true
}

function overlaysEqual(
  left: TwitchEmote[] | undefined,
  right: TwitchEmote[] | undefined
): boolean {
  const leftOverlays = left ?? []
  const rightOverlays = right ?? []

  if (leftOverlays.length !== rightOverlays.length) {
    return false
  }

  for (let index = 0; index < leftOverlays.length; index += 1) {
    const a = leftOverlays[index]!
    const b = rightOverlays[index]!
    if (
      a.id !== b.id ||
      a.code !== b.code ||
      a.provider !== b.provider ||
      a.imageUrl !== b.imageUrl ||
      a.start !== b.start ||
      a.end !== b.end
    ) {
      return false
    }
  }

  return true
}

export function hydrateMessageEmotes<
  T extends {
    text: string
    emotes: TwitchEmote[]
    bits?: number | null
    gifs?: TwitchChatGif[]
  },
>(
  message: T,
  catalog: ThirdPartyEmoteCatalog | null,
  twitchCatalog?: TwitchEmoteHydration | null
): T {
  const cheermoteCatalog =
    twitchCatalog?.cheermotes ?? DEFAULT_CHEERMOTE_CATALOG
  const hydrated = hydrateCheermotes(message, cheermoteCatalog)
  const reservedRanges = (message.gifs ?? []).map((gif) => ({
    start: gif.start,
    end: gif.end,
  }))

  let emotes = upgradeTwitchEmoteImages(hydrated.emotes, twitchCatalog)

  if (catalog) {
    emotes = mergeEmotesFromCodeCatalog(
      hydrated.text,
      emotes,
      catalog,
      undefined,
      reservedRanges
    )
  }

  if (twitchCatalog) {
    emotes = mergeEmotesFromCodeCatalog(
      hydrated.text,
      emotes,
      twitchCatalog.byCode,
      (entry) => entry.provider === "twitch",
      reservedRanges
    )
  }

  if (emotesEqual(emotes, message.emotes)) {
    return message
  }

  return { ...hydrated, emotes }
}

export function hydrateSystemMessageDetails(
  message: TwitchSystemMessage,
  catalog: ThirdPartyEmoteCatalog | null,
  twitchCatalog?: TwitchEmoteHydration | null
): TwitchSystemMessage {
  if (!message.details) {
    return message
  }

  const detailsPayload = {
    text: message.details,
    emotes: message.detailsEmotes ?? [],
  }

  const hydrated = hydrateMessageEmotes(detailsPayload, catalog, twitchCatalog)

  if (hydrated === detailsPayload) {
    return message
  }

  return { ...message, detailsEmotes: hydrated.emotes }
}

function upgradeTwitchEmoteImages(
  emotes: TwitchEmote[],
  twitchCatalog?: TwitchEmoteHydration | null
): TwitchEmote[] {
  if (!twitchCatalog) {
    return emotes
  }

  let changed = false
  const next = emotes.map((emote) => {
    if (emote.provider !== "twitch" || emote.cheermote) {
      return emote
    }

    const fromCatalog =
      twitchCatalog.byId.get(emote.id) ?? twitchCatalog.byCode.get(emote.code)

    if (
      !fromCatalog ||
      fromCatalog.provider !== "twitch" ||
      fromCatalog.imageUrl === emote.imageUrl
    ) {
      return emote
    }

    changed = true
    return {
      ...emote,
      imageUrl: fromCatalog.imageUrl,
    }
  })

  return changed ? next : emotes
}

function mergeEmotesFromCodeCatalog(
  text: string,
  existing: TwitchEmote[],
  catalog: Map<string, EmoteCatalogEntry>,
  accept?: (entry: EmoteCatalogEntry) => boolean,
  reservedRanges: TextRange[] = []
): TwitchEmote[] {
  if (catalog.size === 0) {
    return existing
  }

  let result = existing
  let copied = false
  const ensureCopy = () => {
    if (copied) {
      return
    }
    result = existing.map((emote) => ({
      ...emote,
      overlays: emote.overlays ? [...emote.overlays] : undefined,
    }))
    copied = true
  }

  const existingByRange = new Map<string, number>()
  const existingRanges: TextRange[] = []
  for (let index = 0; index < existing.length; index += 1) {
    const emote = existing[index]!
    existingByRange.set(`${emote.start}:${emote.end}`, index)
    existingRanges.push({ start: emote.start, end: emote.end })
    if (emote.overlays) {
      for (const overlay of emote.overlays) {
        existingByRange.set(`${overlay.start}:${overlay.end}`, index)
        existingRanges.push({ start: overlay.start, end: overlay.end })
      }
    }
  }

  let occupied = normalizeRanges([...existingRanges, ...reservedRanges])
  let lastEmoteIndex: number | null = null
  let changed = false

  const tokenPattern = /\S+/g
  for (const match of text.matchAll(tokenPattern)) {
    const code = match[0]
    const start = match.index ?? -1
    if (start < 0) {
      continue
    }

    const end = start + code.length - 1
    const existingEmoteIndex = existingByRange.get(`${start}:${end}`)

    if (existingEmoteIndex !== undefined) {
      lastEmoteIndex = existingEmoteIndex
      continue
    }

    if (hasOverlap(occupied, start, end)) {
      lastEmoteIndex = null
      continue
    }

    const entry = catalog.get(code)
    if (!entry || (accept && !accept(entry))) {
      lastEmoteIndex = null
      continue
    }

    const isZeroWidth = isSevenTvZeroWidthEmote(entry)

    if (
      isZeroWidth &&
      seventvEmoteRenderOptions.zeroWidthEnabled &&
      lastEmoteIndex !== null
    ) {
      ensureCopy()
      const target = result[lastEmoteIndex]!
      target.overlays = [
        ...(target.overlays ?? []),
        catalogEntryToEmote(entry, start, end),
      ]
      occupied = normalizeRanges([...occupied, { start, end }])
      changed = true
      continue
    }

    ensureCopy()
    result.push(catalogEntryToEmote(entry, start, end))
    existingByRange.set(`${start}:${end}`, result.length - 1)
    occupied = normalizeRanges([...occupied, { start, end }])
    lastEmoteIndex = result.length - 1
    changed = true
  }

  if (!changed) {
    return existing
  }

  return result.sort((left, right) => left.start - right.start)
}

function catalogEntryToEmote(
  entry: EmoteCatalogEntry,
  start: number,
  end: number
): TwitchEmote {
  return {
    id: entry.id,
    code: entry.code,
    provider: entry.provider,
    imageUrl: entry.imageUrl,
    start,
    end,
  }
}

function hasOverlap(ranges: TextRange[], start: number, end: number) {
  return ranges.some((range) => start <= range.end && end >= range.start)
}

function normalizeRanges(ranges: TextRange[]): TextRange[] {
  const sorted = ranges
    .filter((range) => range.start >= 0 && range.end >= range.start)
    .sort((left, right) => left.start - right.start)

  if (sorted.length === 0) {
    return []
  }

  const merged = [sorted[0]!]

  for (const range of sorted.slice(1)) {
    const current = merged[merged.length - 1]!
    if (range.start <= current.end + 1) {
      current.end = Math.max(current.end, range.end)
      continue
    }

    merged.push({ ...range })
  }

  return merged
}

type BetterTtvChannelOwner = {
  bttvUserId: string
  login: string
}

function mapBetterTtvEmote(
  emote: BetterTtvEmote,
  channelOwner?: BetterTtvChannelOwner
): EmoteCatalogEntry {
  const owner = resolveBetterTtvEmoteOwner(emote, channelOwner)

  return {
    id: emote.id,
    code: emote.code,
    provider: "bttv",
    imageUrl: `https://cdn.betterttv.net/emote/${encodeURIComponent(emote.id)}/1x.${emote.imageType ?? "webp"}`,
    ownerName: owner?.name,
    ownerLogin: owner?.login,
  }
}

function resolveBetterTtvEmoteOwner(
  emote: BetterTtvEmote,
  channelOwner?: BetterTtvChannelOwner
): { name: string; login: string | undefined } | null {
  const login = emote.user?.name?.trim() || undefined
  const name = emote.user?.displayName?.trim() || login
  if (name) {
    return { name, login }
  }

  if (channelOwner && emote.userId === channelOwner.bttvUserId) {
    return { name: channelOwner.login, login: channelOwner.login }
  }

  return null
}

async function fetchBetterTtvGlobalEmotes(): Promise<EmoteCatalogEntry[]> {
  const response = await fetchJson<BetterTtvEmote[]>(
    "https://api.betterttv.net/3/cached/emotes/global"
  )
  return response.map((emote) => mapBetterTtvEmote(emote))
}

async function fetchBetterTtvRoomEmotes(
  roomId: string,
  channelLogin: string
): Promise<EmoteCatalogEntry[]> {
  let response: BetterTtvUserResponse
  try {
    response = await fetchJson<BetterTtvUserResponse>(
      `https://api.betterttv.net/3/cached/users/twitch/${encodeURIComponent(roomId)}`
    )
  } catch (error) {
    if (error instanceof ThirdPartyHttpError && error.status === 404) {
      return []
    }
    throw error
  }

  const login = normalizeChannelLogin(channelLogin)
  const channelOwner =
    response.id && login ? { bttvUserId: response.id, login } : undefined

  return [
    ...(response.channelEmotes ?? []),
    ...(response.sharedEmotes ?? []),
  ].map((emote) => mapBetterTtvEmote(emote, channelOwner))
}

function mapFrankerFaceZEmote(
  emote: FrankerFaceZEmote
): EmoteCatalogEntry | null {
  const imageUrl = emote.animated?.["1"] ?? emote.urls?.["1"] ?? ""
  if (!imageUrl) return null

  return {
    id: String(emote.id),
    code: emote.name,
    provider: "ffz",
    imageUrl,
    ownerName: emote.owner?.display_name ?? emote.owner?.name,
    ownerLogin: emote.owner?.name,
  }
}

function compactFrankerFaceZEmotes(
  entries: Array<EmoteCatalogEntry | null>
): EmoteCatalogEntry[] {
  return entries.filter((emote): emote is EmoteCatalogEntry => emote !== null)
}

async function fetchFrankerFaceZGlobalEmotes(): Promise<EmoteCatalogEntry[]> {
  const response = await fetchJson<FrankerFaceZGlobalResponse>(
    "https://api.frankerfacez.com/v1/set/global"
  )
  return compactFrankerFaceZEmotes(
    extractFrankerFaceZGlobalEmotes(response).map((emote) =>
      mapFrankerFaceZEmote(emote)
    )
  )
}

async function fetchFrankerFaceZRoomEmotes(
  roomId: string
): Promise<EmoteCatalogEntry[]> {
  let response: FrankerFaceZRoomResponse
  try {
    response = await fetchJson<FrankerFaceZRoomResponse>(
      `https://api.frankerfacez.com/v1/room/id/${encodeURIComponent(roomId)}`
    )
  } catch (error) {
    if (error instanceof ThirdPartyHttpError && error.status === 404) {
      return []
    }
    throw error
  }

  return compactFrankerFaceZEmotes(
    extractFrankerFaceZEmotes(response.sets).map((emote) =>
      mapFrankerFaceZEmote(emote)
    )
  )
}

function mapSevenTvEmote(emote: SevenTvEmote): EmoteCatalogEntry | null {
  const imageUrl = buildSevenTvImageUrl(emote.data?.host)
  if (!imageUrl) return null

  const owner = emote.data?.owner
  const twitchConnection = owner?.connections?.find(
    (connection) => connection.platform === "TWITCH"
  )

  return {
    id: emote.id,
    code: emote.name,
    provider: "7tv",
    imageUrl,
    aliases: emote.data?.alias,
    ownerName: owner?.display_name ?? owner?.username,
    ownerLogin: twitchConnection?.username ?? owner?.username,
    seventvFlags: emote.data?.flags,
    listed: emote.data?.listed ?? true,
  }
}

function compactSevenTvEmotes(
  entries: Array<EmoteCatalogEntry | null>
): EmoteCatalogEntry[] {
  const { showUnlistedEmotes } = thirdPartyEmoteFetchOptions

  return entries.flatMap((emote) =>
    emote !== null && (showUnlistedEmotes || emote.listed !== false)
      ? [emote]
      : []
  )
}

async function fetchSevenTvGlobalEmotes(): Promise<EmoteCatalogEntry[]> {
  const response = await fetchJson<SevenTvEmoteSet>(
    "https://7tv.io/v3/emote-sets/global"
  )
  return compactSevenTvEmotes(
    (response.emotes ?? []).map((emote) => mapSevenTvEmote(emote))
  )
}

async function fetchSevenTvRoomEmotes(
  roomId: string
): Promise<EmoteCatalogEntry[]> {
  let response: SevenTvUserResponse
  try {
    response = await fetchJson<SevenTvUserResponse>(
      `https://7tv.io/v3/users/twitch/${encodeURIComponent(roomId)}`
    )
  } catch (error) {
    if (error instanceof ThirdPartyHttpError && error.status === 404) {
      clearSevenTvRoomBinding(roomId)
      return []
    }
    throw error
  }

  const emoteSetId = response.emote_set?.id?.trim() ?? ""
  const seventvUserId = response.user?.id?.trim() ?? ""
  const twitchConnectionIndex = (response.user?.connections ?? []).findIndex(
    (connection) => connection.platform === "TWITCH"
  )

  if (emoteSetId || seventvUserId) {
    setSevenTvRoomBinding(roomId, {
      emoteSetId,
      seventvUserId,
      twitchConnectionIndex: Math.max(twitchConnectionIndex, 0),
    })
  } else {
    clearSevenTvRoomBinding(roomId)
  }

  return compactSevenTvEmotes(
    (response.emote_set?.emotes ?? []).map((emote) => mapSevenTvEmote(emote))
  )
}

function setSevenTvRoomBinding(roomId: string, binding: SevenTvRoomBinding) {
  const previous = roomSevenTvBindings.get(roomId)
  if (previous) {
    removeRoomFromIndex(sevenTvEmoteSetRooms, previous.emoteSetId, roomId)
    removeRoomFromIndex(sevenTvUserRooms, previous.seventvUserId, roomId)
  }

  roomSevenTvBindings.set(roomId, binding)
  addRoomToIndex(sevenTvEmoteSetRooms, binding.emoteSetId, roomId)
  addRoomToIndex(sevenTvUserRooms, binding.seventvUserId, roomId)
}

function clearSevenTvRoomBinding(roomId: string) {
  const previous = roomSevenTvBindings.get(roomId)
  if (!previous) return

  roomSevenTvBindings.delete(roomId)
  removeRoomFromIndex(sevenTvEmoteSetRooms, previous.emoteSetId, roomId)
  removeRoomFromIndex(sevenTvUserRooms, previous.seventvUserId, roomId)
}

function clearAllSevenTvRoomBindings() {
  roomSevenTvBindings.clear()
  sevenTvEmoteSetRooms.clear()
  sevenTvUserRooms.clear()
}

function addRoomToIndex(
  index: Map<string, Set<string>>,
  key: string,
  roomId: string
) {
  const normalized = key.trim()
  if (!normalized) return
  let rooms = index.get(normalized)
  if (!rooms) {
    rooms = new Set()
    index.set(normalized, rooms)
  }
  rooms.add(roomId)
}

function removeRoomFromIndex(
  index: Map<string, Set<string>>,
  key: string,
  roomId: string
) {
  const normalized = key.trim()
  if (!normalized) return
  const rooms = index.get(normalized)
  if (!rooms) return
  rooms.delete(roomId)
  if (rooms.size === 0) {
    index.delete(normalized)
  }
}

function extractFrankerFaceZGlobalEmotes(
  response: FrankerFaceZGlobalResponse
): FrankerFaceZEmote[] {
  const defaultSets = new Set((response.default_sets ?? []).map(String))

  return Object.entries(response.sets ?? {}).flatMap(([setId, set]) =>
    defaultSets.size === 0 || defaultSets.has(setId)
      ? (set.emoticons ?? [])
      : []
  )
}

function extractFrankerFaceZEmotes(
  sets: Record<string, FrankerFaceZSet> | undefined
): FrankerFaceZEmote[] {
  return Object.values(sets ?? {}).flatMap((set) => set.emoticons ?? [])
}

function buildSevenTvImageUrl(host: SevenTvHost | undefined): string {
  if (!host?.url) {
    return ""
  }

  const file =
    host.files?.find((candidate) => candidate.name.startsWith("1x.")) ??
    host.files?.[0]

  if (!file?.name) {
    return ""
  }

  return `https:${host.url}/${file.name}`
}

class ThirdPartyHttpError extends Error {
  status: number

  constructor(url: string, status: number) {
    super(`Failed to fetch ${url}: ${status}`)
    this.name = "ThirdPartyHttpError"
    this.status = status
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await devLoggedFetch(url, {
    signal: AbortSignal.timeout(THIRD_PARTY_EMOTE_FETCH_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new ThirdPartyHttpError(url, response.status)
  }

  return (await response.json()) as T
}
