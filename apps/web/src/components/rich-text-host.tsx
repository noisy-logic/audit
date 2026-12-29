/**
 * The app's rich text, offered to components (`context.richText`): its editor and its read-only
 * view, drawn under the owner of the place that asks, so they get the app's query cache, router
 * and words. Their code is loaded the first time a component draws one; a component's own bundle
 * never carries it.
 */
import type { Mounted, RichTextHost } from "@audit/component-sdk/web"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { Skeleton } from "@audit/kit/skeleton"
import { getOwner, type JSX, type Owner, runWithOwner, Suspense, untrack } from "solid-js"
import { lazy } from "../lib/lazy.ts"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"

const EditorSurface = lazy(() =>
  import("../editor/editor-surface.tsx").then((module) => ({ default: module.EditorSurface })),
)
const RichTextView = lazy(() =>
  import("../editor/rich-text-view.tsx").then((module) => ({ default: module.RichTextView })),
)
// Markdown is read into the editor's JSON with the reader, never in a component's bundle.
const MarkdownView = lazy(() =>
  Promise.all([import("../editor/rich-text-view.tsx"), import("@audit/editor/markdown")]).then(
    ([view, markdown]) => ({
      default: (props: { readonly markdown: string }) => (
        <view.RichTextView doc={markdown.markdownToJson(props.markdown)} />
      ),
    }),
  ),
)

/**
 * Draws `draw(props)` into `element` under `owner`. A new `value` (or `markdown`) draws it again:
 * the editor reads its text once, and a component passes another value only to replace the text.
 */
const mountUnder = <P extends { readonly value?: unknown; readonly markdown?: string }>(
  owner: Owner | null,
  element: HTMLElement,
  props: P,
  draw: (props: P) => JSX.Element,
): Mounted<P> => {
  const [state, setState] = createStore<P>({ ...props })
  const dispose = runWithOwner(owner, () =>
    render(
      () => (
        <Suspense fallback={<Skeleton class="h-9 w-full" />}>
          {(() => {
            void state.value
            void state.markdown
            return untrack(() => draw(state))
          })()}
        </Suspense>
      ),
      element,
    ),
  )
  return {
    update: (next) => setState({ ...next }),
    unmount: () => dispose?.(),
  }
}

/** `fallback` is the owner for a component that draws outside Solid, with no owner of its own. */
export const richTextHost = (fallback: () => Owner | null): RichTextHost => ({
  edit: (element, props) =>
    mountUnder(getOwner() ?? fallback(), element, props, (state) => (
      <EditorSurface
        variant="rich"
        label={state.label}
        placeholder={state.placeholder}
        content={state.value as RichDoc | null}
        project={state.project ?? null}
        autofocus={state.autofocus === true}
        onChange={(editor) => state.onChange(editor.getJSON())}
      />
    )),
  view: (element, props) =>
    mountUnder(getOwner() ?? fallback(), element, props, (state) =>
      state.markdown === undefined ? (
        <RichTextView doc={state.value} linkCards />
      ) : (
        <MarkdownView markdown={state.markdown} />
      ),
    ),
})
