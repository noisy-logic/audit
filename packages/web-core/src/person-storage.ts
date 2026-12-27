/**
 * Browser storage that belongs to the signed-in person. Several people can use one browser, so
 * anything that holds someone's content or points at their things (chat drafts, unsaved doc edits,
 * open doc tabs, pins, the last channel) is kept under a key naming them. Keys without a person are
 * what stores wrote before they were per person, or while nobody is known yet (tests); the first
 * person to sign in afterwards takes them over.
 */

/** Keys holding one value per person. */
const SINGLE_KEYS = [
  "audit.docTabs",
  "audit.docExplorer",
  "audit.unsavedSource",
  "audit.lastChannel",
  "audit.sidebar.pins",
  "audit.myTasks.layout",
  "audit.chatStars",
] as const

/** The last signed-in person, kept so an offline reload still opens the app (`sessionQuery`). */
export const LAST_PERSON_KEY = "audit.me"

/** Prefix of the chat drafts; each draft has its own key after it. */
const DRAFT_BASE = "audit.chatDraft"

let person: string | null = null
const resets = new Set<() => void>()

const storage = (): Storage | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

/**
 * The storage key of `base` for the signed-in person (`base` itself while nobody is known).
 * `audit.sidebar.back` lives in the tab's session storage, so nothing older needs adopting.
 */
export const personKey = (base: (typeof SINGLE_KEYS)[number] | "audit.sidebar.back"): string =>
  person === null ? base : `${base}.${person}`

/** Where the signed-in person's chat drafts start; a draft's own key follows it. */
export const draftPrefix = (): string =>
  person === null ? `${DRAFT_BASE}:` : `${DRAFT_BASE}.${person}:`

/**
 * Runs `reset` whenever the signed-in person changes, so a store drops what it read for the
 * previous one. Stores call it once, when their module loads.
 */
export const onPersonChange = (reset: () => void): void => {
  resets.add(reset)
}

const move = (store: Storage, from: string, to: string) => {
  const value = store.getItem(from)
  if (value === null) return
  store.setItem(to, value)
  store.removeItem(from)
}

/** Moves values written without a person to `id`. */
const adoptUnowned = (id: string) => {
  const store = storage()
  if (store === undefined) return
  for (const base of SINGLE_KEYS) move(store, base, `${base}.${id}`)
  const unowned = `${DRAFT_BASE}:`
  for (const key of Object.keys(store)) {
    if (key.startsWith(unowned)) {
      move(store, key, `${DRAFT_BASE}.${id}:${key.slice(unowned.length)}`)
    }
  }
}

/**
 * Sets whose storage the stores read and write: the signed-in user's id, or `null` once nobody is.
 * Call before anything of theirs renders.
 */
export const setStoragePerson = (id: string | null): void => {
  if (id === person) return
  person = id
  try {
    if (id !== null) adoptUnowned(id)
  } catch {
    // Storage unavailable or full: values without a person stay where they are.
  }
  for (const reset of resets) reset()
}

const draftKeysOf = (store: Storage, id: string) => {
  const prefix = `${DRAFT_BASE}.${id}:`
  return Object.keys(store).filter((key) => key.startsWith(prefix))
}

const unsavedCount = (store: Storage, id: string): number => {
  try {
    const parsed: unknown = JSON.parse(store.getItem(`audit.unsavedSource.${id}`) ?? "{}")
    return typeof parsed === "object" && parsed !== null ? Object.keys(parsed).length : 0
  } catch {
    return 0
  }
}

/** Work kept only in this browser: how many unsent chat drafts and docs with unsaved edits. */
export interface UnsentWork {
  readonly drafts: number
  readonly docs: number
}

/** The unsent work `id` has in this browser. */
export const unsentWorkOf = (id: string): UnsentWork => {
  const store = storage()
  if (store === undefined) return { drafts: 0, docs: 0 }
  return { drafts: draftKeysOf(store, id).length, docs: unsavedCount(store, id) }
}

/**
 * Removes the content `id` left in this browser (chat drafts and unsaved doc edits) when they sign
 * out. Their layout choices (tabs, pins, last channel) stay, under their key, for next time.
 */
export const forgetPersonContent = (id: string): void => {
  const store = storage()
  if (store === undefined) return
  for (const key of draftKeysOf(store, id)) store.removeItem(key)
  store.removeItem(`audit.unsavedSource.${id}`)
  // Without this, going offline right after signing out would open the app as them.
  store.removeItem(LAST_PERSON_KEY)
}
