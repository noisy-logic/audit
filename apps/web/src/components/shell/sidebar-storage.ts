import { useSyncExternalStore } from "react"

/** Pinned project ids, newest pin last. */
const PINS_KEY = "audit.sidebar.pins"
/** Whether the Recents group is expanded. */
const RECENTS_KEY = "audit.sidebar.recents"
/** The last workspace page, where the Back item of a project, admin or settings view goes. */
const BACK_KEY = "audit.sidebar.back"

const listeners = new Set<() => void>()
const emit = () => {
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  // Other tabs change pins too.
  window.addEventListener("storage", listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", listener)
  }
}

const read = (storage: () => Storage, key: string): string | null => {
  try {
    return storage().getItem(key)
  } catch {
    return null
  }
}

const write = (storage: () => Storage, key: string, value: string): void => {
  try {
    storage().setItem(key, value)
  } catch {
    // Storage can be unavailable (private mode); the change then lasts for this page only.
  }
  emit()
}

const local = () => window.localStorage
const session = () => window.sessionStorage

let pinsRaw: string | null = null
let pinsCache: ReadonlyArray<string> = []

const readPins = (): ReadonlyArray<string> => {
  const raw = read(local, PINS_KEY)
  if (raw === pinsRaw) return pinsCache
  pinsRaw = raw
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]")
    pinsCache = Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : []
  } catch {
    pinsCache = []
  }
  return pinsCache
}

/** Project ids pinned to the sidebar, in pin order. */
export const usePinnedProjects = (): ReadonlyArray<string> =>
  useSyncExternalStore(subscribe, readPins, () => pinsCache)

/** Pins or unpins a project. */
export const setProjectPinned = (projectId: string, pinned: boolean): void => {
  const rest = readPins().filter((id) => id !== projectId)
  write(local, PINS_KEY, JSON.stringify(pinned ? [...rest, projectId] : rest))
}

const readRecentsOpen = () => read(local, RECENTS_KEY) !== "collapsed"

/** Whether the Recents group is expanded (the default). */
export const useRecentsOpen = (): boolean =>
  useSyncExternalStore(subscribe, readRecentsOpen, () => true)

export const setRecentsOpen = (open: boolean): void =>
  write(local, RECENTS_KEY, open ? "expanded" : "collapsed")

/** Remembers a workspace page as the target of Back. Kept per tab, so it survives a reload. */
export const rememberWorkspacePath = (href: string): void => {
  if (read(session, BACK_KEY) === href) return
  try {
    session().setItem(BACK_KEY, href)
  } catch {
    // Without storage Back goes home.
  }
}

/** Where Back goes: the last workspace page visited in this tab, or home. */
export const workspaceBackPath = (): string => read(session, BACK_KEY) ?? "/"
