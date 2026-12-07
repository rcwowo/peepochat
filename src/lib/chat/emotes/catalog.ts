import { devFetchLogger } from "@/lib/dev-logger"
import {
  buildThirdPartyEmoteCatalog,
  getThirdPartyEmoteSets,
  getThirdPartyEmoteSetsWithStatus,
  type EmoteCatalogEntry,
  type ThirdPartyEmoteCatalog,
  type ThirdPartyEmoteSets,
  type TwitchEmoteHydration,
} from "@/lib/chat/emotes/emotes"
import {
  isFollowerChannelEmote,
  isSubscriptionChannelEmote,
  type TwitchChatEmote,
  type TwitchUser,
} from "@/lib/twitch/auth/api"
import {
  bucketUnclaimedTwitchUserEmotes,
  getTwitchUserEmoteCategoryLabel,
  isKnownTwitchUserEmoteCategoryId,
  TWITCH_USER_EMOTE_CATEGORIES,
} from "@/lib/twitch/emotes/categories"
import { resolveBroadcasterProfiles } from "@/lib/twitch/channel/broadcaster-profiles"
import { loadTwitchEmotesForComposer } from "@/lib/twitch/emotes/session"

export {
  clearChannelTwitchEmoteCache,
  clearTwitchEmoteSessionCache,
} from "@/lib/twitch/emotes/session"
export {
  clearBroadcasterProfileCache,
  clearBroadcasterProfileForRoom,
} from "@/lib/twitch/channel/broadcaster-profiles"
import { sortPickerEmotes } from "@/lib/chat/emotes/picker-layout"
import { EMOTE_PLATFORM_META } from "@/lib/chat/emotes/platform-meta"
import {
  DEFAULT_CHEERMOTE_CATALOG,
  fetchCheermotes,
  type CheermoteCatalog,
} from "@/lib/twitch/emotes/cheermotes"
import type { TwitchEmoteProvider } from "@/lib/twitch/chat/chat"

/**
 * Emote cache invalidation (keep layers in sync):
 *
 * | Event | third-party (`chat-emotes`) | Helix (`twitch-emote-session`) | profiles | room bundle (this file) |
 * |-------|------------------------------|--------------------------------|----------|-------------------------|
 * | Logout / disconnect all channels | clear all | clear all | clear all | clear all |
 * | Auth token / user change | — | clear all | clear all | clear all |
 * | Emote provider toggles | — | — | — | refresh per channel via hook |
 * | Manual refresh / per-room reload | clear room | clear room channel | — | clear room |
 */

export type ComposerEmote = EmoteCatalogEntry

export type EmotePickerCategory = {
  id: string
  /** Tooltip and screen-reader label */
  label: string
  iconSrc: string
  iconAlt: string
  emotes: ComposerEmote[]
}

export type EmotePickerPlatformId = TwitchEmoteProvider

export type EmotePickerPlatform = {
  id: EmotePickerPlatformId
  label: string
  iconSrc: string
  categories: EmotePickerCategory[]
}

export type ComposerEmoteCatalog = {
  platforms: EmotePickerPlatform[]
  byCode: Map<string, ComposerEmote>
  twitchById: Map<string, ComposerEmote>
  thirdPartyById: Map<string, ComposerEmote>
}

export type ChannelProfileHint = {
  login: string
  displayName?: string
  profileImageUrl?: string
  roomId?: string
}

export type ComposerEmoteLoadOptions = {
  roomId: string
  channelLogin: string
  accessToken?: string
  clientId?: string
  userId?: string
  channelHints?: ChannelProfileHint[]
}

export type RoomEmoteBundlePartialListener = (bundle: RoomEmoteBundle) => void

const EMPTY_THIRD_PARTY_SETS: ThirdPartyEmoteSets = {
  bttv: { channel: [], global: [] },
  ffz: { channel: [], global: [] },
  "7tv": { channel: [], global: [] },
}

type CategoryIconRef =
  | { kind: "platform"; platformId: EmotePickerPlatformId }
  | { kind: "broadcaster"; ownerId: string }
  | { kind: "current-channel" }
  | { kind: "emote-preview" }

type CategoryDraft = {
  id: string
  label: string
  emotes: TwitchChatEmote[]
  icon: CategoryIconRef
}

const PLATFORM_META = EMOTE_PLATFORM_META

export function createEmptyComposerCatalog(): ComposerEmoteCatalog {
  return {
    platforms: [],
    byCode: new Map(),
    twitchById: new Map(),
    thirdPartyById: new Map(),
  }
}

export function mergeComposerEmoteCatalogs(
  catalogs: ComposerEmoteCatalog[]
): ComposerEmoteCatalog {
  if (catalogs.length === 0) {
    return createEmptyComposerCatalog()
  }
  if (catalogs.length === 1) {
    return catalogs[0]!
  }

  const byCode = new Map<string, ComposerEmote>()
  const twitchById = new Map<string, ComposerEmote>()
  const thirdPartyById = new Map<string, ComposerEmote>()

  for (const catalog of catalogs) {
    for (const [key, value] of catalog.byCode) {
      byCode.set(key, value)
    }
    for (const [key, value] of catalog.twitchById) {
      twitchById.set(key, value)
    }
    for (const [key, value] of catalog.thirdPartyById) {
      thirdPartyById.set(key, value)
    }
  }

  return {
    platforms: [],
    byCode,
    twitchById,
    thirdPartyById,
  }
}

export type RoomEmoteBundle = {
  composer: ComposerEmoteCatalog
  thirdParty: ThirdPartyEmoteCatalog
  cheermotes: CheermoteCatalog
  complete: boolean
}

const roomEmoteBundleCache = new Map<string, RoomEmoteBundle>()
const roomEmoteBundleInflight = new Map<string, Promise<RoomEmoteBundle>>()

export function clearRoomEmoteBundleCache(roomId?: string) {
  if (roomId) {
    for (const key of roomEmoteBundleCache.keys()) {
      if (key.startsWith(`${roomId}:`)) {
        roomEmoteBundleCache.delete(key)
      }
    }
    for (const key of roomEmoteBundleInflight.keys()) {
      if (key.startsWith(`${roomId}:`)) {
        roomEmoteBundleInflight.delete(key)
      }
    }
    return
  }

  roomEmoteBundleCache.clear()
  roomEmoteBundleInflight.clear()
}

export async function rebuildRoomThirdPartyEmoteBundle(
  roomId: string,
  channelLogin: string,
  existingComposer: ComposerEmoteCatalog
): Promise<RoomEmoteBundle> {
  const sets = await getThirdPartyEmoteSets(roomId, channelLogin)
  const thirdParty = buildThirdPartyEmoteCatalog(sets)
  const twitchPlatform = existingComposer.platforms.find(
    (platform) => platform.id === "twitch"
  )
  const channelCategory = existingComposer.platforms
    .flatMap((platform) => platform.categories)
    .find((category) =>
      category.id.endsWith(`-channel-${normalizeChannelLogin(channelLogin)}`)
    )

  const composer = buildComposerCatalog({
    channelLogin,
    thirdPartySets: dedupeThirdPartySets(sets),
    twitchCategories: twitchPlatform?.categories ?? [],
    currentChannelProfile: channelCategory
      ? {
          id: roomId,
          login: normalizeChannelLogin(channelLogin),
          displayName: channelCategory.iconAlt,
          profileImageUrl: channelCategory.iconSrc,
          bannerImageUrl: "",
          description: "",
          createdAt: "",
          broadcasterType: "",
          type: "",
        }
      : undefined,
  })

  let cachedCheermotes = DEFAULT_CHEERMOTE_CATALOG
  for (const [key, entry] of roomEmoteBundleCache.entries()) {
    if (key.startsWith(`${roomId}:`)) {
      cachedCheermotes = entry.cheermotes
      break
    }
  }

  const bundle = {
    composer,
    thirdParty,
    cheermotes: cachedCheermotes,
    complete: true,
  }
  for (const key of roomEmoteBundleCache.keys()) {
    if (key.startsWith(`${roomId}:`)) {
      roomEmoteBundleCache.set(key, bundle)
    }
  }

  return bundle
}

function normalizeChannelLogin(login: string) {
  return login.trim().replace(/^#/, "").toLowerCase()
}

function roomEmoteBundleKey(options: ComposerEmoteLoadOptions) {
  const userId = options.userId?.trim() ?? ""
  const channelLogin = normalizeChannelLogin(options.channelLogin)
  const channelHint = (options.channelHints ?? []).find(
    (hint) => normalizeChannelLogin(hint.login) === channelLogin
  )
  const profileSig = channelHint?.profileImageUrl?.trim() ?? ""
  return `${options.roomId}:${userId}:${profileSig}`
}

/** One network pass per room: third-party + Twitch Helix + profiles (deduped in-flight). */
export async function fetchRoomEmoteBundle(
  options: ComposerEmoteLoadOptions,
  onPartial?: RoomEmoteBundlePartialListener
): Promise<RoomEmoteBundle> {
  const key = roomEmoteBundleKey(options)

  const cached = roomEmoteBundleCache.get(key)
  if (cached) {
    devFetchLogger.debugLazy(() => [
      "room-emotes:cache-hit",
      {
        roomId: options.roomId,
        channel: options.channelLogin,
        emoteCount: cached.composer.byCode.size,
      },
    ])
    onPartial?.(cached)
    return cached
  }

  const pending = roomEmoteBundleInflight.get(key)
  if (pending) {
    devFetchLogger.debugLazy(() => [
      "room-emotes:inflight",
      {
        roomId: options.roomId,
        channel: options.channelLogin,
      },
    ])
    return pending
  }

  devFetchLogger.debugLazy(() => [
    "room-emotes:start",
    {
      roomId: options.roomId,
      channel: options.channelLogin,
      hasAuth: Boolean(options.accessToken?.trim() && options.clientId?.trim()),
    },
  ])

  const promise = buildRoomEmoteBundle(options, onPartial)
    .then((bundle) => {
      if (bundle.complete) {
        roomEmoteBundleCache.set(key, bundle)
      }
      devFetchLogger.debugLazy(() => [
        "room-emotes:success",
        {
          roomId: options.roomId,
          channel: options.channelLogin,
          emoteCount: bundle.composer.byCode.size,
          thirdPartyEmoteCount: bundle.thirdParty.size,
          complete: bundle.complete,
        },
      ])
      return bundle
    })
    .finally(() => {
      if (roomEmoteBundleInflight.get(key) === promise) {
        roomEmoteBundleInflight.delete(key)
      }
    })

  roomEmoteBundleInflight.set(key, promise)
  return promise
}

async function buildRoomEmoteBundle(
  options: ComposerEmoteLoadOptions,
  onPartial?: RoomEmoteBundlePartialListener
): Promise<RoomEmoteBundle> {
  const { roomId, channelLogin, accessToken, clientId, userId } = options
  const canLoadTwitch = Boolean(accessToken?.trim() && clientId?.trim())

  let twitchBundle: RoomEmoteBundle | null = null
  let thirdPartyBundle: RoomEmoteBundle | null = null
  let thirdPartySetsResult: ThirdPartyEmoteSets = EMPTY_THIRD_PARTY_SETS
  let currentChannelProfile: TwitchUser | undefined

  const emitPartial = () => {
    if (!onPartial) {
      return
    }

    if (twitchBundle && thirdPartyBundle) {
      onPartial(
        mergeRoomEmoteBundles(
          twitchBundle,
          thirdPartySetsResult,
          options,
          currentChannelProfile
        )
      )
      return
    }

    if (twitchBundle) {
      onPartial(twitchBundle)
      return
    }

    if (thirdPartyBundle) {
      onPartial(thirdPartyBundle)
    }
  }

  const thirdPartyPromise = getThirdPartyEmoteSetsWithStatus(
    roomId,
    channelLogin,
    (thirdPartySets) => {
      thirdPartySetsResult = thirdPartySets
      thirdPartyBundle = buildThirdPartyRoomEmoteBundle(
        options,
        thirdPartySets,
        twitchBundle?.cheermotes ?? DEFAULT_CHEERMOTE_CATALOG,
        false
      )
      emitPartial()
    }
  )
    .then(({ sets: thirdPartySets, complete: thirdPartyComplete }) => {
      thirdPartySetsResult = thirdPartySets
      thirdPartyBundle = buildThirdPartyRoomEmoteBundle(
        options,
        thirdPartySets,
        twitchBundle?.cheermotes ?? DEFAULT_CHEERMOTE_CATALOG,
        thirdPartyComplete
      )
      emitPartial()
      return { sets: thirdPartySets, complete: thirdPartyComplete }
    })
    .catch(() => {
      thirdPartySetsResult = EMPTY_THIRD_PARTY_SETS
      thirdPartyBundle = buildThirdPartyRoomEmoteBundle(
        options,
        EMPTY_THIRD_PARTY_SETS,
        twitchBundle?.cheermotes ?? DEFAULT_CHEERMOTE_CATALOG,
        false
      )
      emitPartial()
      return { sets: EMPTY_THIRD_PARTY_SETS, complete: false }
    })

  const twitchPromise = canLoadTwitch
    ? Promise.all([
        loadTwitchEmotesForComposer({
          roomId,
          accessToken,
          clientId,
          userId,
        }),
        fetchCheermotes(accessToken!, clientId!, roomId).then(
          (catalog) => ({ ok: true, catalog }),
          () => ({ ok: false, catalog: DEFAULT_CHEERMOTE_CATALOG })
        ),
      ])
        .then(async ([twitchEmotes, cheermotesResult]) => {
          const built = await buildTwitchRoomEmoteBundle(
            options,
            twitchEmotes,
            cheermotesResult.catalog,
            twitchEmotes.complete && cheermotesResult.ok
          )
          twitchBundle = built.bundle
          currentChannelProfile = built.currentChannelProfile
          emitPartial()
          return {
            twitchEmotes,
            cheermotes: cheermotesResult.catalog,
            complete: twitchEmotes.complete && cheermotesResult.ok,
          }
        })
        .catch(() => null)
    : Promise.resolve(null)

  const [thirdPartyResult, twitchResult] = await Promise.all([
    thirdPartyPromise,
    twitchPromise,
  ])
  const { sets: thirdPartySets, complete: thirdPartyComplete } =
    thirdPartyResult

  if (!twitchResult) {
    const complete = thirdPartyComplete && !canLoadTwitch
    const resolvedThirdPartyBundle = thirdPartyBundle as RoomEmoteBundle | null
    if (resolvedThirdPartyBundle) {
      return { ...resolvedThirdPartyBundle, complete }
    }
    return buildThirdPartyRoomEmoteBundle(
      options,
      thirdPartySets,
      DEFAULT_CHEERMOTE_CATALOG,
      complete
    )
  }

  const { twitchEmotes, cheermotes, complete: twitchComplete } = twitchResult
  const thirdParty = buildThirdPartyEmoteCatalog(thirdPartySets)

  const {
    global: twitchGlobal,
    channel: twitchChannelRaw,
    userAll: twitchUserAll,
    userChannel: twitchUserChannel,
  } = twitchEmotes

  const twitchDrafts = partitionTwitchEmotes({
    roomId,
    channelLogin,
    channelEmotes: twitchChannelRaw,
    userChannelEmotes: twitchUserChannel,
    userAllEmotes: twitchUserAll,
    globalEmotes: twitchGlobal,
  })

  const profiles = await resolveBroadcasterProfiles({
    accessToken: accessToken ?? "",
    clientId: clientId ?? "",
    roomId,
    channelLogin,
    hints: options.channelHints ?? [],
    ownerIds: collectBroadcasterOwnerIds(twitchDrafts),
  })

  const twitchCategories = reorderTwitchCategories(
    resolveCategoryDrafts(twitchDrafts, profiles, roomId, channelLogin),
    channelLogin
  )

  const composer = buildComposerCatalog({
    channelLogin,
    thirdPartySets: dedupeThirdPartySets(thirdPartySets),
    twitchCategories,
    currentChannelProfile: profiles.get(roomId),
  })

  return {
    composer,
    thirdParty,
    cheermotes,
    complete: thirdPartyComplete && twitchComplete,
  }
}

async function buildTwitchRoomEmoteBundle(
  options: ComposerEmoteLoadOptions,
  twitchEmotes: Awaited<ReturnType<typeof loadTwitchEmotesForComposer>>,
  cheermotes: CheermoteCatalog,
  complete: boolean
): Promise<{
  bundle: RoomEmoteBundle
  currentChannelProfile?: TwitchUser
}> {
  const { roomId, channelLogin, accessToken, clientId } = options

  const {
    global: twitchGlobal,
    channel: twitchChannelRaw,
    userAll: twitchUserAll,
    userChannel: twitchUserChannel,
  } = twitchEmotes

  const twitchDrafts = partitionTwitchEmotes({
    roomId,
    channelLogin,
    channelEmotes: twitchChannelRaw,
    userChannelEmotes: twitchUserChannel,
    userAllEmotes: twitchUserAll,
    globalEmotes: twitchGlobal,
  })

  const profiles = await resolveBroadcasterProfiles({
    accessToken: accessToken ?? "",
    clientId: clientId ?? "",
    roomId,
    channelLogin,
    hints: options.channelHints ?? [],
    ownerIds: collectBroadcasterOwnerIds(twitchDrafts),
  })

  const currentChannelProfile = profiles.get(roomId)
  const twitchCategories = reorderTwitchCategories(
    resolveCategoryDrafts(twitchDrafts, profiles, roomId, channelLogin),
    channelLogin
  )

  const composer = buildComposerCatalog({
    channelLogin,
    thirdPartySets: EMPTY_THIRD_PARTY_SETS,
    twitchCategories,
    currentChannelProfile,
  })

  return {
    bundle: {
      composer,
      thirdParty: buildThirdPartyEmoteCatalog(EMPTY_THIRD_PARTY_SETS),
      cheermotes,
      complete,
    },
    currentChannelProfile,
  }
}

function buildThirdPartyRoomEmoteBundle(
  options: ComposerEmoteLoadOptions,
  thirdPartySets: ThirdPartyEmoteSets,
  cheermotes: CheermoteCatalog,
  complete: boolean
): RoomEmoteBundle {
  const { channelLogin, roomId } = options
  const channelHint = (options.channelHints ?? []).find(
    (hint) =>
      normalizeChannelLogin(hint.login) === normalizeChannelLogin(channelLogin)
  )

  const composer = buildComposerCatalog({
    channelLogin,
    thirdPartySets: dedupeThirdPartySets(thirdPartySets),
    twitchCategories: [],
    currentChannelProfile: channelHint
      ? {
          id: roomId,
          login: normalizeChannelLogin(channelLogin),
          displayName: channelHint.displayName ?? channelLogin,
          profileImageUrl: channelHint.profileImageUrl ?? "",
          bannerImageUrl: "",
          description: "",
          createdAt: "",
          broadcasterType: "",
          type: "",
        }
      : undefined,
  })

  return {
    composer,
    thirdParty: buildThirdPartyEmoteCatalog(thirdPartySets),
    cheermotes,
    complete,
  }
}

function mergeRoomEmoteBundles(
  twitchBundle: RoomEmoteBundle,
  thirdPartySets: ThirdPartyEmoteSets,
  options: ComposerEmoteLoadOptions,
  currentChannelProfile?: TwitchUser
): RoomEmoteBundle {
  const twitchPlatform = twitchBundle.composer.platforms.find(
    (platform) => platform.id === "twitch"
  )

  const composer = buildComposerCatalog({
    channelLogin: options.channelLogin,
    thirdPartySets: dedupeThirdPartySets(thirdPartySets),
    twitchCategories: twitchPlatform?.categories ?? [],
    currentChannelProfile,
  })

  return {
    composer,
    thirdParty: buildThirdPartyEmoteCatalog(thirdPartySets),
    cheermotes: twitchBundle.cheermotes,
    complete: false,
  }
}

function collectBroadcasterOwnerIds(drafts: CategoryDraft[]): string[] {
  const ownerIds: string[] = []

  for (const draft of drafts) {
    if (draft.icon.kind === "broadcaster") {
      ownerIds.push(draft.icon.ownerId)
    }
  }

  return [...new Set(ownerIds)]
}

function reorderTwitchCategories(
  categories: EmotePickerCategory[],
  channelLogin: string
): EmotePickerCategory[] {
  const channelOrder = [
    `twitch-channel-sub-${channelLogin}`,
    `twitch-channel-follower-${channelLogin}`,
    `twitch-channel-unlocks-${channelLogin}`,
  ]

  const channel = channelOrder
    .map((id) => categories.find((category) => category.id === id))
    .filter((category): category is EmotePickerCategory => Boolean(category))

  const subs = categories
    .filter((category) => category.id.startsWith("twitch-sub-"))
    .sort((left, right) => left.label.localeCompare(right.label))

  const userEntitlements = TWITCH_USER_EMOTE_CATEGORIES.map((definition) =>
    categories.find((category) => category.id === definition.id)
  ).filter((category): category is EmotePickerCategory => Boolean(category))

  const channelPoints = categories
    .filter((category) => category.id.startsWith("twitch-channel-points-"))
    .sort((left, right) => left.label.localeCompare(right.label))

  const otherTypes = categories
    .filter(
      (category) =>
        category.id.startsWith("twitch-type-") &&
        !isKnownTwitchUserEmoteCategoryId(category.id)
    )
    .sort((left, right) => left.label.localeCompare(right.label))

  const global = categories.find((category) => category.id === "twitch-global")

  return [
    ...channel,
    ...subs,
    ...userEntitlements,
    ...channelPoints,
    ...otherTypes,
    ...(global ? [global] : []),
  ]
}

function partitionTwitchEmotes(sources: {
  roomId: string
  channelLogin: string
  channelEmotes: TwitchChatEmote[]
  userChannelEmotes: TwitchChatEmote[]
  userAllEmotes: TwitchChatEmote[]
  globalEmotes: TwitchChatEmote[]
}): CategoryDraft[] {
  const claimed = new Set<string>()
  const {
    roomId,
    channelLogin,
    channelEmotes,
    userChannelEmotes,
    userAllEmotes,
    globalEmotes,
  } = sources
  const drafts: CategoryDraft[] = []

  const claim = (emotes: TwitchChatEmote[]) => {
    const result: TwitchChatEmote[] = []
    for (const emote of emotes) {
      const key = emote.name.toLowerCase()
      if (claimed.has(key)) continue
      claimed.add(key)
      result.push(emote)
    }
    return result
  }

  const pushDraft = (
    draft: Omit<CategoryDraft, "emotes"> & { emotes: TwitchChatEmote[] }
  ) => {
    const emotes = claim(draft.emotes)
    if (emotes.length === 0) return
    drafts.push({ ...draft, emotes })
  }

  const subscriptionCodesOnChannel = new Set(
    channelEmotes.flatMap((emote) =>
      isSubscriptionChannelEmote(emote) ? [emote.name.toLowerCase()] : []
    )
  )

  pushDraft({
    id: `twitch-channel-sub-${channelLogin}`,
    label: `${channelLogin} subscriber`,
    icon: { kind: "current-channel" },
    emotes: userChannelEmotes.filter((emote) =>
      subscriptionCodesOnChannel.has(emote.name.toLowerCase())
    ),
  })

  const followerCodesOnChannel = new Set(
    channelEmotes.flatMap((emote) =>
      isFollowerChannelEmote(emote) ? [emote.name.toLowerCase()] : []
    )
  )

  const followerEmotesById = new Map<string, TwitchChatEmote>()
  for (const emote of [
    ...channelEmotes.filter((emote) => isFollowerChannelEmote(emote)),
    ...userChannelEmotes.filter(
      (emote) =>
        emote.ownerId === roomId &&
        (isFollowerChannelEmote(emote) ||
          followerCodesOnChannel.has(emote.name.toLowerCase()))
    ),
  ]) {
    if (!followerEmotesById.has(emote.id)) {
      followerEmotesById.set(emote.id, emote)
    }
  }

  pushDraft({
    id: `twitch-channel-follower-${channelLogin}`,
    label: `${channelLogin} follower`,
    icon: { kind: "current-channel" },
    emotes: [...followerEmotesById.values()],
  })

  pushDraft({
    id: `twitch-channel-unlocks-${channelLogin}`,
    label: `${channelLogin} unlocks`,
    icon: { kind: "current-channel" },
    emotes: userChannelEmotes.filter(
      (emote) =>
        !isSubscriptionChannelEmote(emote) &&
        !isFollowerChannelEmote(emote) &&
        emote.ownerId === roomId
    ),
  })

  const globallyUsableOtherChannelKeys = new Set<string>()
  for (const emote of userChannelEmotes) {
    if (!emote.ownerId || emote.ownerId === roomId) continue
    globallyUsableOtherChannelKeys.add(
      `${emote.ownerId}:${emote.name.toLowerCase()}`
    )
  }

  const subsByOwner = new Map<string, TwitchChatEmote[]>()
  for (const emote of userAllEmotes) {
    if (!emote.ownerId || emote.ownerId === roomId) continue

    const emoteKey = `${emote.ownerId}:${emote.name.toLowerCase()}`
    const isSubEmote = isSubscriptionChannelEmote(emote)
    const isFollowerUnlockedAsSub =
      isFollowerChannelEmote(emote) &&
      globallyUsableOtherChannelKeys.has(emoteKey)

    if (!isSubEmote && !isFollowerUnlockedAsSub) continue

    const bucket = subsByOwner.get(emote.ownerId) ?? []
    bucket.push(emote)
    subsByOwner.set(emote.ownerId, bucket)
  }

  for (const ownerId of subsByOwner.keys()) {
    pushDraft({
      id: `twitch-sub-${ownerId}`,
      label: "Sub emotes",
      icon: { kind: "broadcaster", ownerId },
      emotes: subsByOwner.get(ownerId) ?? [],
    })
  }

  const unclaimedUserEmotes = userAllEmotes.filter(
    (emote) => !claimed.has(emote.name.toLowerCase())
  )
  const {
    entitlement,
    channelPointsByOwner,
    otherChannelSubsByOwner,
    extraGlobals,
  } = bucketUnclaimedTwitchUserEmotes(unclaimedUserEmotes, roomId)

  for (const [ownerId, emotes] of otherChannelSubsByOwner) {
    pushDraft({
      id: `twitch-sub-${ownerId}`,
      label: "Sub emotes",
      icon: { kind: "broadcaster", ownerId },
      emotes,
    })
  }

  for (const definition of TWITCH_USER_EMOTE_CATEGORIES) {
    const emotes = entitlement.get(definition.id)
    if (!emotes || emotes.length === 0) continue

    pushDraft({
      id: definition.id,
      label: definition.label,
      icon: { kind: "emote-preview" },
      emotes,
    })
  }

  for (const [categoryId, emotes] of entitlement) {
    if (
      isKnownTwitchUserEmoteCategoryId(categoryId) ||
      !categoryId.startsWith("twitch-type-")
    ) {
      continue
    }

    pushDraft({
      id: categoryId,
      label: getTwitchUserEmoteCategoryLabel(categoryId),
      icon: { kind: "emote-preview" },
      emotes,
    })
  }

  for (const [ownerId, emotes] of channelPointsByOwner) {
    pushDraft({
      id: `twitch-channel-points-${ownerId}`,
      label: "Channel points",
      icon: { kind: "broadcaster", ownerId },
      emotes,
    })
  }

  pushDraft({
    id: "twitch-global",
    label: "Twitch global",
    icon: { kind: "platform", platformId: "twitch" },
    emotes: [...globalEmotes, ...extraGlobals],
  })

  return drafts
}

function formatBroadcasterEmotesLabel(
  profile: TwitchUser | undefined,
  fallbackLogin?: string
): string {
  const name =
    profile?.displayName?.trim() ||
    profile?.login?.trim() ||
    fallbackLogin?.trim() ||
    "Channel"

  return `${name}'s Emotes`
}

function resolveCategoryLabel(
  draft: CategoryDraft,
  profiles: Map<string, TwitchUser>
): string {
  if (draft.id.startsWith("twitch-sub-")) {
    const ownerId = draft.id.slice("twitch-sub-".length)
    return formatBroadcasterEmotesLabel(profiles.get(ownerId))
  }

  return draft.label
}

function resolveCategoryDrafts(
  drafts: CategoryDraft[],
  profiles: Map<string, TwitchUser>,
  roomId: string,
  channelLogin: string
): EmotePickerCategory[] {
  const currentProfile =
    profiles.get(roomId) ??
    [...profiles.values()].find(
      (user) => user.login === channelLogin.toLowerCase()
    )

  return drafts.map((draft) => {
    const sorted = dedupeComposerEmotes(
      sortPickerEmotes(
        draft.emotes.map((emote) => toComposerEmote(emote, profiles))
      )
    )
    const icon = resolveCategoryIcon(
      draft.icon,
      profiles,
      currentProfile,
      channelLogin,
      sorted
    )

    const label = resolveCategoryLabel(draft, profiles)

    return {
      id: draft.id,
      label,
      iconSrc: icon.src,
      iconAlt: label,
      emotes: sorted,
    }
  })
}

function resolveCategoryIcon(
  icon: CategoryIconRef,
  profiles: Map<string, TwitchUser>,
  currentProfile: TwitchUser | undefined,
  channelLogin: string,
  emotes: ComposerEmote[] = []
): { src: string; alt: string } {
  if (icon.kind === "emote-preview") {
    const preview = emotes[0]
    if (preview?.imageUrl) {
      return { src: preview.imageUrl, alt: preview.code }
    }
    return {
      src: PLATFORM_META.twitch.iconSrc,
      alt: PLATFORM_META.twitch.label,
    }
  }

  if (icon.kind === "platform") {
    const meta = PLATFORM_META[icon.platformId]
    return { src: meta.iconSrc, alt: meta.label }
  }

  if (icon.kind === "current-channel") {
    if (currentProfile?.profileImageUrl) {
      return {
        src: currentProfile.profileImageUrl,
        alt: currentProfile.displayName || channelLogin,
      }
    }
    return { src: PLATFORM_META.twitch.iconSrc, alt: channelLogin }
  }

  const profile = profiles.get(icon.ownerId)
  if (profile?.profileImageUrl) {
    return {
      src: profile.profileImageUrl,
      alt: profile.displayName || profile.login,
    }
  }

  return { src: PLATFORM_META.twitch.iconSrc, alt: "Channel" }
}

function dedupeThirdPartySets(sets: ThirdPartyEmoteSets): ThirdPartyEmoteSets {
  const result = { ...sets }

  for (const provider of ["7tv", "bttv", "ffz"] as const) {
    const channelCodes = new Set(
      result[provider].channel.map((emote) => emote.code.toLowerCase())
    )
    result[provider] = {
      channel: result[provider].channel,
      global: result[provider].global.filter(
        (emote) => !channelCodes.has(emote.code.toLowerCase())
      ),
    }
  }

  return result
}

function buildComposerCatalog(sources: {
  channelLogin: string
  thirdPartySets: ThirdPartyEmoteSets
  twitchCategories: EmotePickerCategory[]
  currentChannelProfile?: TwitchUser
}): ComposerEmoteCatalog {
  const byCode = new Map<string, ComposerEmote>()
  const twitchById = new Map<string, ComposerEmote>()
  const thirdPartyById = new Map<string, ComposerEmote>()
  const login = sources.channelLogin

  const registerEmotes = (emotes: ComposerEmote[]) => {
    for (const emote of emotes) {
      byCode.set(emote.code, emote)
      if (emote.provider === "twitch") {
        twitchById.set(emote.id, emote)
      } else {
        thirdPartyById.set(`${emote.provider}:${emote.id}`, emote)
      }
    }
  }

  for (const category of sources.twitchCategories) {
    registerEmotes(category.emotes)
  }

  const thirdPartyPlatforms = buildThirdPartyPlatforms(
    sources.thirdPartySets,
    login,
    sources.currentChannelProfile,
    registerEmotes
  )

  const platforms: EmotePickerPlatform[] = []

  if (sources.twitchCategories.length > 0) {
    platforms.push({
      id: "twitch",
      ...PLATFORM_META.twitch,
      categories: sources.twitchCategories,
    })
  }

  platforms.push(...thirdPartyPlatforms)

  return { platforms, byCode, twitchById, thirdPartyById }
}

function buildThirdPartyPlatforms(
  sets: ThirdPartyEmoteSets,
  channelLogin: string,
  currentChannelProfile: TwitchUser | undefined,
  registerEmotes: (emotes: ComposerEmote[]) => void
): EmotePickerPlatform[] {
  const platforms: EmotePickerPlatform[] = []
  const channelIconSrc = currentChannelProfile?.profileImageUrl ?? undefined
  const channelIconAlt = currentChannelProfile?.displayName ?? channelLogin

  for (const provider of ["7tv", "bttv", "ffz"] as const) {
    const { channel, global } = sets[provider]
    const categories: EmotePickerCategory[] = []
    const meta = PLATFORM_META[provider]

    if (channel.length > 0) {
      const sorted = dedupeComposerEmotes(sortPickerEmotes(channel))
      const id = `${provider}-channel-${channelLogin}`
      categories.push({
        id,
        label: `#${channelLogin}`,
        iconSrc: channelIconSrc ?? meta.iconSrc,
        iconAlt: channelIconAlt,
        emotes: sorted,
      })
      registerEmotes(sorted)
    }

    if (global.length > 0) {
      const sorted = dedupeComposerEmotes(sortPickerEmotes(global))
      const id = `${provider}-global`
      categories.push({
        id,
        label: `${meta.label} global`,
        iconSrc: meta.iconSrc,
        iconAlt: meta.label,
        emotes: sorted,
      })
      registerEmotes(sorted)
    }

    if (categories.length > 0) {
      platforms.push({
        id: provider,
        ...meta,
        categories,
      })
    }
  }

  return platforms
}

function toComposerEmote(
  emote: TwitchChatEmote,
  profiles?: Map<string, TwitchUser>
): ComposerEmote {
  const ownerId = emote.ownerId
  const ownerProfile = ownerId ? profiles?.get(ownerId) : undefined

  return {
    id: emote.id,
    code: emote.name,
    provider: "twitch",
    imageUrl: emote.imageUrl,
    ownerId,
    ownerLogin: ownerProfile?.login,
    ownerName: ownerProfile?.displayName || ownerProfile?.login,
  }
}

function dedupeComposerEmotes(emotes: ComposerEmote[]): ComposerEmote[] {
  const seen = new Set<string>()
  const result: ComposerEmote[] = []

  for (const emote of emotes) {
    const key = `${emote.provider}:${emote.id}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(emote)
  }

  return result
}

export function getDefaultPickerSelection(catalog: ComposerEmoteCatalog): {
  platformId: EmotePickerPlatformId
  categoryId: string
} | null {
  const platform =
    catalog.platforms.find((entry) => entry.id === "twitch") ??
    catalog.platforms[0]

  if (!platform || platform.categories.length === 0) {
    return null
  }

  return {
    platformId: platform.id,
    categoryId: platform.categories[0]!.id,
  }
}

export function findPickerCategory(
  catalog: ComposerEmoteCatalog,
  platformId: EmotePickerPlatformId,
  categoryId: string
): EmotePickerCategory | null {
  const platform = catalog.platforms.find((entry) => entry.id === platformId)
  return (
    platform?.categories.find((category) => category.id === categoryId) ?? null
  )
}

export function getTwitchEmoteHydration(
  catalog: ComposerEmoteCatalog,
  cheermotes?: CheermoteCatalog
): TwitchEmoteHydration | null {
  if (catalog.twitchById.size === 0 && !cheermotes) {
    return null
  }

  return {
    byCode: catalog.byCode,
    byId: catalog.twitchById,
    cheermotes: cheermotes ?? DEFAULT_CHEERMOTE_CATALOG,
  }
}
