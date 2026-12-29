/**
 * Mounting a component's slot into a place of the interface. The slot's code loads first when it
 * is lazy; while it loads, the place reports `loading`. What the component throws, on mount, on
 * update or on unmount, is caught and reported as `failed` with its message: the place shows it
 * with Retry, and nothing outside the place is touched. Unmounting before the code arrived mounts
 * nothing at all, so a place left quickly leaks nothing.
 */
import {
  resolveSlot,
  type Mounted,
  type SlotSource,
  type WebContext,
} from "@audit/component-sdk/web"
import { COMPONENT_SCOPE_ATTRIBUTE } from "@audit/component-sdk/shared"
import { componentStyle } from "./styles.ts"

export type SlotStatus =
  | { readonly status: "loading" }
  | { readonly status: "mounted" }
  | { readonly status: "failed"; readonly error: string }

export interface SlotHandle<P> {
  /** Shows other props in the same place, keeping the component's state when it can. */
  readonly update: (props: P) => void
  readonly unmount: () => void
}

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message !== "" ? error.message : String(error)

/**
 * Mounts `source` into `element`, which is marked as the component's so its scoped stylesheet
 * applies. `onStatus` hears every change; `wrap` runs the component's mount and updates (the
 * interface runs them under the owner of the place, so a Solid component inherits the app's
 * contexts) and hands it `fail` for what the component throws later, from an effect of its own.
 */
export const mountSlot = <P>(
  source: SlotSource<P>,
  element: HTMLElement,
  props: P,
  context: WebContext,
  onStatus: (status: SlotStatus) => void,
  wrap: <A>(mount: () => A, fail: (error: unknown) => void) => A = (mount) => mount(),
): SlotHandle<P> => {
  element.setAttribute(COMPONENT_SCOPE_ATTRIBUTE, context.componentId)
  let current = props
  let mounted: Mounted<P> | undefined
  let gone = false
  const fail = (error: unknown) => {
    console.error(`Component ${context.componentId} failed in its slot`, error)
    const failed = mounted
    mounted = undefined
    if (failed !== undefined) {
      try {
        failed.unmount()
      } catch {
        // It already failed; its own leftovers go with the element's children below.
      }
    }
    element.replaceChildren()
    onStatus({ status: "failed", error: messageOf(error) })
  }
  onStatus({ status: "loading" })
  // Its stylesheet first, so nothing of it shows unstyled.
  Promise.all([resolveSlot(source), componentStyle(context.componentId)]).then(
    ([slot]) => {
      if (gone) return
      try {
        mounted = wrap(() => slot(element, current, context), fail)
        onStatus({ status: "mounted" })
      } catch (error) {
        fail(error)
      }
    },
    (error: unknown) => {
      if (!gone) fail(error)
    },
  )
  return {
    update: (next) => {
      current = next
      const target = mounted
      if (target === undefined || gone) return
      try {
        if (target.update !== undefined) wrap(() => target.update?.(next), fail)
        else {
          target.unmount()
          element.replaceChildren()
          resolveSlot(source).then((slot) => {
            if (gone || mounted !== target) return
            try {
              mounted = wrap(() => slot(element, current, context), fail)
            } catch (error) {
              fail(error)
            }
          }, fail)
        }
      } catch (error) {
        fail(error)
      }
    },
    unmount: () => {
      if (gone) return
      gone = true
      const target = mounted
      mounted = undefined
      try {
        target?.unmount()
      } catch (error) {
        console.error(`Component ${context.componentId} failed to unmount`, error)
      }
      element.replaceChildren()
    },
  }
}
