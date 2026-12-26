/**
 * What the sidebar remembers on this device: its width and whether it is a rail (for everyone
 * using the browser), the projects the person pinned, and the workspace page a project view was
 * entered from (theirs, see `person-storage.ts`).
 */
import { onPersonChange, personKey } from "./person-storage.ts"
import { createStore, type Readable } from "./store.ts"

export const SIDEBAR_WIDTH = { min: 200, default: 260, max: 480 } as const

export const COLLAPSED_KEY = "audit.sidebar.collapsed"
export const WIDTH_KEY = "audit.sidebar.width"

const read = (storage: () => Storage, key: string): string | null => {
  try {
    return storage().getItem(key)
  } catch {
    return null
  }
}

const write = (storage: () => Storage, key: string, value: string) => {
  try {
    storage().setItem(key, value)
  } catch {
    // Storage disabled or full: the choice lasts for this page only.
  }
}

const local = () => localStorage
const session = () => sessionStorage

/** Whether the sidebar is the icon rail; `Ctrl+\` and the footer button switch it. */
export const sidebarCollapsed = createStore(read(local, COLLAPSED_KEY) === "true")
sidebarCollapsed.subscribe(() => write(local, COLLAPSED_KEY, String(sidebarCollapsed.get())))

const storedWidth = Number(read(local, WIDTH_KEY))

/** The sidebar's width in px, kept between the limits. */
export const sidebarWidth = createStore(
  Number.isFinite(storedWidth) && storedWidth > 0
    ? Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, storedWidth))
    : SIDEBAR_WIDTH.default,
)
sidebarWidth.subscribe(() => write(local, WIDTH_KEY, String(sidebarWidth.get())))

const readPins = (): ReadonlyArray<string> => {
  try {
    const parsed: unknown = JSON.parse(read(local, personKey("audit.sidebar.pins")) ?? "[]")
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []
  } catch {
    return []
  }
}

const pins = createStore<ReadonlyArray<string>>(readPins())
onPersonChange(() => pins.set(readPins()))

/** The ids of the projects pinned to the sidebar, in the order they were pinned. */
export const pinnedProjects: Readable<ReadonlyArray<string>> = pins

/** Pins or unpins a project. */
export const setPinned = (projectId: string, pinned: boolean): void => {
  const current = pins.get()
  if (current.includes(projectId) === pinned) return
  const next = pinned ? [...current, projectId] : current.filter((id) => id !== projectId)
  pins.set(next)
  write(local, personKey("audit.sidebar.pins"), JSON.stringify(next))
}

/** Where "Back" in a project view leads: the workspace page it was entered from. */
export const sidebarBackPath = (): string | null => read(session, personKey("audit.sidebar.back"))

/** Remembers the workspace page the person is on, for the next project view's "Back". */
export const rememberWorkspacePath = (path: string): void =>
  write(session, personKey("audit.sidebar.back"), path)
