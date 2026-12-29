import type { JsonNode } from "@audit/editor/json"

/** A span of the editor's text: positions in that editor, and the text it shows. */
export interface SurfaceSelection {
  readonly from: number
  readonly to: number
  readonly text: string
}

/**
 * What the doc header acts on (Copy as Markdown, a component's rewrite and insert), whichever editor shows
 * the doc: live preview or source mode.
 */
export interface TextSurface {
  /** The selection, its text without editor syntax (for components' text actions). */
  readonly selection: () => SurfaceSelection
  /** Replaces a range `selection` returned with text, as typed there. */
  readonly replace: (range: { readonly from: number; readonly to: number }, text: string) => void
  /** The whole doc as it reads now, unsaved edits included. */
  readonly doc: () => JsonNode
}
