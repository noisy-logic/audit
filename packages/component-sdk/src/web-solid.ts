/**
 * Solid components as slots. In a bundle `solid-js` is the app's own (see `SHARED_MODULES`), and
 * the host calls `mount` under the owner of the place it fills: `render` here makes a child of that
 * owner, so the component lives in the app's reactive graph and the kit's words reach the kit
 * components it bundles. Data comes through the context: `useComponent().api`, and the app's
 * query cache as `queryClient` (a component that wants `@tanstack/solid-query`'s hooks bundles it
 * and wraps its tree in its `QueryClientProvider` with that client).
 */
import { createComponent, createContext, type JSX, useContext } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { render } from "solid-js/web"
import type { Slot, WebContext } from "./web.ts"

const Context = createContext<WebContext>()

/** The context of the component being rendered: its API client, realtime, texts, toasts… */
export const useComponent = (): WebContext => {
  const context = useContext(Context)
  if (context === undefined) throw new Error("useComponent is called outside a component's slot")
  return context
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
