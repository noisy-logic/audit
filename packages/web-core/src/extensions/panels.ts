/**
 * Panels of the whole app that features add (`registerWebFeature`, `panels`), such as an installed
 * component's. One is open at a time; which one, and each one's width, are remembered in this
 * browser for the person, so a reload or the next visit finds it as it was. A panel whose feature
 * goes (turned off, no longer available for the person) closes with it.
 */
import type { PanelRequest } from "@audit/component-sdk/web"
import { createStore, type Readable } from "../store.ts"

export interface FeaturePanel {
  /** Unique among every feature's panels: `<feature>:<panel>`. */
  readonly id: string
  /** Translated when called. */
  readonly label: () => string
  /** A Lucide icon name. */
  readonly icon: string
}

export interface OpenPanel {
  readonly id: string
  readonly request: PanelRequest | null
  /** Opened again on load, not by the person: it takes no focus. */
  readonly restored?: true
}

export const PANEL_MIN_WIDTH = 320
export const PANEL_MAX_WIDTH = 640
export const PANEL_DEFAULT_WIDTH = 400

const OPEN_KEY = "audit.panel.open"
const WIDTH_KEY = "audit.panel.width."

const storage = (): Storage | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

const registered = createStore<ReadonlyArray<FeaturePanel>>([])
const open = createStore<OpenPanel | null>(null)
let requests = 0

/** The panels there are now, in the order their features registered. */
export const featurePanels: Readable<ReadonlyArray<FeaturePanel>> = registered

/** The panel open now. */
export const openPanel: Readable<OpenPanel | null> = open

/** The panel open when the page was last left, to open again once its feature is there. */
export const rememberedPanel = (): string | null => storage()?.getItem(OPEN_KEY) ?? null

const remember = (id: string | null) => {
  try {
    if (id === null) storage()?.removeItem(OPEN_KEY)
    else storage()?.setItem(OPEN_KEY, id)
  } catch {
    // Storage unavailable: it opens closed next time.
  }
}

/** Opens panel `id` (closing any other), with `data` as a new request. */
export const showPanel = (id: string, data?: unknown): void => {
  if (!registered.get().some((panel) => panel.id === id)) return
  requests += 1
  open.set({ id, request: data === undefined ? null : { id: requests, data } })
  remember(id)
}

/** Closes panel `id` when it is the open one. */
export const hidePanel = (id: string): void => {
  if (open.get()?.id !== id) return
  open.set(null)
  remember(null)
}

export const togglePanel = (id: string): void =>
  open.get()?.id === id ? hidePanel(id) : showPanel(id)

/** Reopens the remembered panel, without a request, when it is registered. */
export const restorePanel = (): void => {
  const id = rememberedPanel()
  if (id !== null && open.get() === null && registered.get().some((panel) => panel.id === id))
    open.set({ id, request: null, restored: true })
}

/** A panel's width, as the person last left it. */
export const panelWidth = (id: string): number => {
  const saved = Number(storage()?.getItem(WIDTH_KEY + id))
  return Number.isFinite(saved) && saved >= PANEL_MIN_WIDTH && saved <= PANEL_MAX_WIDTH
    ? saved
    : PANEL_DEFAULT_WIDTH
}

export const setPanelWidth = (id: string, width: number): void => {
  try {
    storage()?.setItem(WIDTH_KEY + id, String(Math.round(width)))
  } catch {
    // Storage unavailable: the default width next time.
  }
}

/** Adds panels until the returned function is called; an open one of them closes then. */
export const registerFeaturePanels = (added: ReadonlyArray<FeaturePanel>): (() => void) => {
  if (added.length === 0) return () => {}
  registered.set([...registered.get(), ...added])
  return () => {
    registered.set(registered.get().filter((panel) => !added.includes(panel)))
    const current = open.get()
    // Closed without forgetting it: a panel that comes back (available again) opens as it was.
    if (current !== null && added.some((panel) => panel.id === current.id)) open.set(null)
  }
}
