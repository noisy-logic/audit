/**
 * The editors, loaded on demand. Import from here, never from the files beside it: these components
 * fetch TipTap and the editor the first time one renders (wrap them in `Suspense`), so a page that
 * only shows rich text (`RichTextView`) never downloads it. `preloadEditor` starts the download
 * early, on the hover or focus of an Edit button. The live doc's editor comes in its own chunk.
 */
import { lazy } from "solid-js"

const editors = () => import("./editors.ts")

export const RichTextEditor = lazy(() =>
  editors().then((module) => ({ default: module.RichTextEditor })),
)

export const Composer = lazy(() => editors().then((module) => ({ default: module.Composer })))

export const CollabEditor = lazy(() =>
  import("./collab.ts").then((module) => ({ default: module.CollabEditor })),
)

/** Starts loading the editor without showing it. */
export const preloadEditor = (): void => {
  void editors()
}

export type { RichTextEditorProps } from "./rich-text-editor.tsx"
export type { ComposerProps } from "./composer.tsx"
export type { CollabEditorProps } from "./collab-editor.tsx"
export type { CollabSource, EditorContext } from "./editor-surface.tsx"
export { RichTextGroup, RichTextView, type RichTextVariant } from "./rich-text-view.tsx"
export { RichTextScopeContext, type RichTextScope } from "./chips.tsx"
