import type { TtsVoiceAssignment } from "@/lib/tts/tts-config"

export const TTS_DATABASE_NAME = "peepochat-tts"
const DB_NAME = TTS_DATABASE_NAME
const ASSIGNMENTS_STORE = "assignments"
const SOUND_EFFECTS_STORE = "soundEffects"
const MAX_CACHED_VOICE_ASSIGNMENTS = 2_000

export type TtsDbMigration = {
  version: number
  migrate: (database: IDBDatabase, transaction: IDBTransaction | null) => void
}

const TTS_DB_MIGRATIONS: TtsDbMigration[] = [
  {
    version: 1,
    migrate(database) {
      if (!database.objectStoreNames.contains(ASSIGNMENTS_STORE)) {
        const store = database.createObjectStore(ASSIGNMENTS_STORE, {
          keyPath: "userName",
        })
        store.createIndex("lastSeenAt", "lastSeenAt", { unique: false })
      }

      if (!database.objectStoreNames.contains(SOUND_EFFECTS_STORE)) {
        database.createObjectStore(SOUND_EFFECTS_STORE, { keyPath: "id" })
      }
    },
  },
]

const DB_VERSION = TTS_DB_MIGRATIONS[TTS_DB_MIGRATIONS.length - 1]!.version

export function applyTtsDbMigrations(
  database: IDBDatabase,
  oldVersion: number,
  transaction: IDBTransaction | null,
  migrations: readonly TtsDbMigration[] = TTS_DB_MIGRATIONS
) {
  for (const migration of migrations) {
    if (oldVersion < migration.version) {
      migration.migrate(database, transaction)
    }
  }
}

const voiceAssignmentCache = new Map<string, TtsVoiceAssignment | null>()

function cacheVoiceAssignment(
  userName: string,
  assignment: TtsVoiceAssignment | null
) {
  if (
    !voiceAssignmentCache.has(userName) &&
    voiceAssignmentCache.size >= MAX_CACHED_VOICE_ASSIGNMENTS
  ) {
    const oldest = voiceAssignmentCache.keys().next().value
    if (oldest !== undefined) {
      voiceAssignmentCache.delete(oldest)
    }
  }
  voiceAssignmentCache.set(userName, assignment)
}

export type TtsSoundEffectAudioRecord = {
  id: string
  blob: Blob
  fileName: string
  mimeType: string
  size: number
}

export type TtsSoundEffectAudioBackup = {
  id: string
  fileName: string
  mimeType: string
  data: string
}

let databasePromise: Promise<IDBDatabase> | null = null

export function closeTtsDatabase() {
  const pending = databasePromise
  databasePromise = null
  voiceAssignmentCache.clear()
  void pending?.then(
    (database) => database.close(),
    () => undefined
  )
}

function openTtsDatabase(): Promise<IDBDatabase> {
  if (databasePromise) {
    return databasePromise
  }

  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this browser"))
      return
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION)

    request.onupgradeneeded = (event) => {
      applyTtsDbMigrations(
        request.result,
        event.oldVersion,
        request.transaction
      )
    }

    const release = () => {
      if (databasePromise === pending) {
        databasePromise = null
      }
    }

    request.onsuccess = () => {
      const database = request.result
      if (databasePromise !== pending) {
        database.close()
        reject(new Error("TTS database was closed"))
        return
      }
      database.onversionchange = () => {
        database.close()
        release()
      }
      database.onclose = release
      resolve(database)
    }

    request.onerror = () => {
      release()
      reject(request.error ?? new Error("Failed to open TTS database"))
    }

    request.onblocked = () => {
      release()
      reject(new Error("TTS database is blocked by another tab"))
    }
  })

  databasePromise = pending
  return pending
}

function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openTtsDatabase().then(
    (database) =>
      new Promise<T>((resolve, reject) => {
        const transaction = database.transaction(storeName, mode)
        const request = run(transaction.objectStore(storeName))

        transaction.oncomplete = () => resolve(request.result)
        transaction.onerror = () =>
          reject(
            request.error ?? transaction.error ?? new Error("TTS store error")
          )
        transaction.onabort = () =>
          reject(
            request.error ??
              transaction.error ??
              new Error("TTS store transaction aborted")
          )
      })
  )
}

function replaceStore<T>(storeName: string, records: T[]): Promise<void> {
  return openTtsDatabase().then(
    (database) =>
      new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(storeName, "readwrite")
        const store = transaction.objectStore(storeName)

        transaction.oncomplete = () => resolve()
        transaction.onerror = () =>
          reject(transaction.error ?? new Error("TTS store error"))
        transaction.onabort = () =>
          reject(
            transaction.error ?? new Error("TTS store transaction aborted")
          )

        try {
          store.clear()
          for (const record of records) {
            store.put(record)
          }
        } catch (error) {
          transaction.abort()
          reject(error)
        }
      })
  )
}

export async function getVoiceAssignment(
  userName: string
): Promise<TtsVoiceAssignment | undefined> {
  if (voiceAssignmentCache.has(userName)) {
    return voiceAssignmentCache.get(userName) ?? undefined
  }
  const result = await withStore<TtsVoiceAssignment | undefined>(
    ASSIGNMENTS_STORE,
    "readonly",
    (store) => store.get(userName)
  )
  cacheVoiceAssignment(userName, result ?? null)
  return result
}

export async function putVoiceAssignment(
  assignment: TtsVoiceAssignment
): Promise<IDBValidKey> {
  const key = await withStore(ASSIGNMENTS_STORE, "readwrite", (store) =>
    store.put(assignment)
  )
  cacheVoiceAssignment(assignment.userName, assignment)
  return key
}

export async function deleteVoiceAssignment(
  userName: string
): Promise<undefined> {
  const result = await withStore(ASSIGNMENTS_STORE, "readwrite", (store) =>
    store.delete(userName)
  )
  cacheVoiceAssignment(userName, null)
  return result
}

export function getAllVoiceAssignments(): Promise<TtsVoiceAssignment[]> {
  return withStore(ASSIGNMENTS_STORE, "readonly", (store) => store.getAll())
}

export async function replaceVoiceAssignments(
  assignments: TtsVoiceAssignment[]
): Promise<void> {
  await replaceStore(ASSIGNMENTS_STORE, assignments)
  voiceAssignmentCache.clear()
  for (const assignment of assignments) {
    cacheVoiceAssignment(assignment.userName, assignment)
  }
}

export type UserDirectoryEntry = {
  login: string
  assignment: TtsVoiceAssignment | null
}

export function buildUserDirectoryPage(
  page: number,
  pageSize: number,
  extraLogins: string[],
  include: (entry: UserDirectoryEntry) => boolean
) {
  const extras = [...new Set(extraLogins)].sort()
  const items: UserDirectoryEntry[] = []
  const skip = page * pageSize
  let extraIndex = 0
  let total = 0

  const emit = (entry: UserDirectoryEntry) => {
    if (!include(entry)) {
      return
    }
    if (total >= skip && items.length < pageSize) {
      items.push(entry)
    }
    total += 1
  }

  return {
    add(assignment: TtsVoiceAssignment) {
      while (
        extraIndex < extras.length &&
        extras[extraIndex]! < assignment.userName
      ) {
        emit({ login: extras[extraIndex]!, assignment: null })
        extraIndex += 1
      }
      if (extras[extraIndex] === assignment.userName) {
        extraIndex += 1
      }
      emit({ login: assignment.userName, assignment })
    },
    finish() {
      while (extraIndex < extras.length) {
        emit({ login: extras[extraIndex]!, assignment: null })
        extraIndex += 1
      }
      return { items, total }
    },
  }
}

export async function getUserDirectoryPage(
  page: number,
  pageSize: number,
  extraLogins: string[],
  include: (entry: UserDirectoryEntry) => boolean
): Promise<{ items: UserDirectoryEntry[]; total: number }> {
  const database = await openTtsDatabase()

  return new Promise((resolve, reject) => {
    const builder = buildUserDirectoryPage(page, pageSize, extraLogins, include)
    const transaction = database.transaction(ASSIGNMENTS_STORE, "readonly")
    const request = transaction.objectStore(ASSIGNMENTS_STORE).openCursor()

    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        resolve(builder.finish())
        return
      }
      builder.add(cursor.value as TtsVoiceAssignment)
      cursor.continue()
    }

    request.onerror = () =>
      reject(request.error ?? new Error("Failed to read voice assignments"))
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Failed to read voice assignments"))
  })
}

export function getSoundEffectAudio(
  id: string
): Promise<TtsSoundEffectAudioRecord | undefined> {
  return withStore(SOUND_EFFECTS_STORE, "readonly", (store) => store.get(id))
}

export function putSoundEffectAudio(
  record: TtsSoundEffectAudioRecord
): Promise<IDBValidKey> {
  return withStore(SOUND_EFFECTS_STORE, "readwrite", (store) =>
    store.put(record)
  )
}

export function deleteSoundEffectAudio(id: string): Promise<undefined> {
  return withStore(SOUND_EFFECTS_STORE, "readwrite", (store) =>
    store.delete(id)
  )
}

function getAllSoundEffectAudio(): Promise<TtsSoundEffectAudioRecord[]> {
  return withStore(SOUND_EFFECTS_STORE, "readonly", (store) => store.getAll())
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const chunkSize = 0x8000
  let binary = ""

  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }

  return btoa(binary)
}

function base64ToBlob(data: string, mimeType: string): Blob {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }

  return new Blob([bytes], { type: mimeType })
}

export async function listSoundEffectAudioBackups(
  ids: string[]
): Promise<TtsSoundEffectAudioBackup[]> {
  const wanted = new Set(ids)
  const records = await getAllSoundEffectAudio()

  return Promise.all(
    records
      .filter((record) => wanted.has(record.id))
      .map(async (record) => ({
        id: record.id,
        fileName: record.fileName,
        mimeType: record.mimeType,
        data: await blobToBase64(record.blob),
      }))
  )
}

function decodeSoundEffectAudioBackups(
  backups: TtsSoundEffectAudioBackup[]
): TtsSoundEffectAudioRecord[] {
  return backups.map((entry) => {
    let blob: Blob
    try {
      blob = base64ToBlob(entry.data, entry.mimeType)
    } catch {
      const label = entry.fileName?.trim() || entry.id
      throw new Error(`Could not decode sound effect audio backup "${label}".`)
    }
    return {
      id: entry.id,
      blob,
      fileName: entry.fileName,
      mimeType: entry.mimeType,
      size: blob.size,
    } satisfies TtsSoundEffectAudioRecord
  })
}

export async function restoreSoundEffectAudioBackups(
  backups: TtsSoundEffectAudioBackup[]
): Promise<void> {
  const audioRecords = decodeSoundEffectAudioBackups(backups)
  await replaceStore(SOUND_EFFECTS_STORE, audioRecords)
}

export async function replaceTtsData({
  assignments,
  soundEffectAudio,
}: {
  assignments: TtsVoiceAssignment[]
  soundEffectAudio: TtsSoundEffectAudioBackup[]
}): Promise<void> {
  const audioRecords = decodeSoundEffectAudioBackups(soundEffectAudio)
  const database = await openTtsDatabase()

  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(
      [ASSIGNMENTS_STORE, SOUND_EFFECTS_STORE],
      "readwrite"
    )

    transaction.oncomplete = () => {
      voiceAssignmentCache.clear()
      for (const assignment of assignments) {
        cacheVoiceAssignment(assignment.userName, assignment)
      }
      resolve()
    }
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("TTS store error"))
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("TTS store transaction aborted"))

    try {
      const assignmentStore = transaction.objectStore(ASSIGNMENTS_STORE)
      const soundStore = transaction.objectStore(SOUND_EFFECTS_STORE)
      assignmentStore.clear()
      soundStore.clear()
      for (const assignment of assignments) {
        assignmentStore.put(assignment)
      }
      for (const record of audioRecords) {
        soundStore.put(record)
      }
    } catch (error) {
      transaction.abort()
      reject(error)
    }
  })
}
