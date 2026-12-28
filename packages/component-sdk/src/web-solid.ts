/**
 * Solid components as slots. In a bundle `solid-js` is the app's own (see `SHARED_MODULES`), and
 * the host calls `mount` under the owner of the place it fills: `render` here makes a child of that
 * owner, so the component lives in the app's reactive graph and the kit's words reach the kit
 * components it bundles. Data comes through the context: `useComponent().api`, and the app's
 * query cache as `queryClient` (a component that wants `@tanstack/solid-query`'s hooks bundles it
 * and wraps its tree in its `QueryClientProvider` with that client).
 */
import {
  createComponent,
  createContext,
  createEffect,
  type JSX,
  on,
  onCleanup,
  useContext,
} from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { insert, render } from "solid-js/web"
import { COMPONENT_SCOPE_ATTRIBUTE } from "./shared.ts"
import type { RichTextEditProps, RichTextViewProps, Slot, WebContext } from "./web.ts"

const Context = createContext<WebContext>()

/** The context of the component being rendered: its API client, realtime, texts, toasts… */
export const useComponent = (): WebContext => {
  const context = useContext(Context)
  if (context === undefined) throw new Error("useComponent is called outside a component's slot")
  return context
}

/**
 * The app's rich text editor as a Solid component (`context.richText.edit`). `value` is where it
 * starts; changing it later replaces the text, so pass a value that changes only when the text
 * should be replaced (another event), not the one `onChange` just reported.
 */
export const RichTextEditor = (props: RichTextEditProps): JSX.Element => {
  const context = useComponent()
  const element = document.createElement("div")
  const current = (): RichTextEditProps => ({
    value: props.value,
    label: props.label,
    onChange: (value) => props.onChange(value),
    ...(props.placeholder === undefined ? {} : { placeholder: props.placeholder }),
    ...(props.project === undefined ? {} : { project: props.project }),
    ...(props.autofocus === undefined ? {} : { autofocus: props.autofocus }),
  })
  const mounted = context.richText.edit(element, current())
  createEffect(
    on(
      () => props.value,
      () => mounted.update?.(current()),
      { defer: true },
    ),
  )
  onCleanup(() => mounted.unmount())
  return element
}

/**
 * Puts what a component draws in a portal back under its stylesheet. The kit's dialogs, popovers
 * and menus draw at the end of the page, outside the component's place, where its scoped rules
 * (`x:` classes, `style.css`) do not reach: wrap its own markup there in `Scoped`. It adds no box.
 */
export const Scoped = (props: { readonly children: JSX.Element }): JSX.Element => {
  const element = document.createElement("div")
  element.setAttribute(COMPONENT_SCOPE_ATTRIBUTE, useComponent().componentId)
  element.style.display = "contents"
  insert(element, () => props.children)
  return element
}

/**
 * Saved rich text (`value`), or Markdown in the app's dialect (`markdown`), drawn read-only by the
 * app (`context.richText.view`): its links are the app's live links.
 */
export const RichText = (props: RichTextViewProps): JSX.Element => {
  const context = useComponent()
  const element = document.createElement("div")
  const current = (): RichTextViewProps =>
    props.markdown === undefined ? { value: props.value } : { markdown: props.markdown }
  const mounted = context.richText.view(element, current())
  createEffect(
    on(
      () => [props.value, props.markdown],
      () => mounted.update?.(current()),
      { defer: true },
    ),
  )
  onCleanup(() => mounted.unmount())
  return element
}

/**
 * A Solid component as a slot. Its props are a store: `update` changes only what changed, so the
 * component keeps its state and its effects rerun only where a prop they read did.
 */
export const solid =
  <P extends object>(Component: (props: P) => JSX.Element): Slot<P> =>
  (element, props, context) => {
    const [state, setState] = createStore<P>({ ...props })
    const unmount = render(
      () =>
        createComponent(Context.Provider, {
          value: context,
          get children() {
            return createComponent(Component, state)
          },
        }),
      element,
    )
    return {
      update: (next) => setState(reconcile({ ...next } as P)),
      unmount,
    }
  }
