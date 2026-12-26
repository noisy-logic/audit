import { readSidebarWidth } from "@audit/ui/sidebar.tsx"
import { useRouterState } from "@tanstack/react-router"
import { useSyncExternalStore } from "react"
import { useWorkspaceLayout } from "../docs/workspace-layout.ts"

/** Below this the sidebar starts as the icon rail (from 768 px; phones use the drawer). */
export const RAIL_BELOW = 1100
/** Docs collapse the sidebar when the note column would be narrower than this. */
export const NOTE_MIN_WIDTH = 700

const DOCS_PATH = /^\/(?:p\/[^/]+\/)?docs(?:\/|$)/

const subscribeWidth = (onChange: () => void) => {
  window.addEventListener("resize", onChange)
  return () => window.removeEventListener("resize", onChange)
}

const useViewportWidth = (): number =>
  useSyncExternalStore(
    subscribeWidth,
    () => window.innerWidth,
    () => RAIL_BELOW,
  )

/** Where the sidebar starts collapsed, and the layout context its open/collapsed choice belongs to. */
export interface SidebarDefault {
  /** `undefined` for the wide default; a choice made in one context never applies to another. */
  readonly context: "narrow" | "docs" | undefined
  readonly defaultOpen: boolean
}

/**
 * Pure rule behind `useSidebarDefault`. The note width is computed with the sidebar open, so
 * collapsing it (which widens the note) does not flip the rule back.
 */
export const sidebarDefault = (input: {
  readonly viewport: number
  readonly sidebarWidth: number
  readonly docs: boolean
  /** Share of the docs workspace the file tree and the side panel take, in percent. */
  readonly docsPanes: number
}): SidebarDefault => {
  if (input.viewport < RAIL_BELOW) return { context: "narrow", defaultOpen: false }
  if (input.docs) {
    const note = ((input.viewport - input.sidebarWidth) * (100 - input.docsPanes)) / 100
    if (note < NOTE_MIN_WIDTH) return { context: "docs", defaultOpen: false }
  }
  return { context: undefined, defaultOpen: true }
}

/**
 * The sidebar's default for this window and page: the icon rail from 768 to 1100 px, and on docs
 * when the note would get under 700 px beside an open sidebar. The person's own choice in each of
 * these contexts still wins (see `SidebarProvider`).
 */
export function useSidebarDefault(person: string): SidebarDefault {
  const viewport = useViewportWidth()
  const docs = useRouterState({ select: (state) => DOCS_PATH.test(state.location.pathname) })
  const layout = useWorkspaceLayout(person)
  return sidebarDefault({
    viewport,
    sidebarWidth: readSidebarWidth(),
    docs,
    docsPanes: (layout.leftOpen ? layout.leftSize : 0) + (layout.rightOpen ? layout.rightSize : 0),
  })
}
