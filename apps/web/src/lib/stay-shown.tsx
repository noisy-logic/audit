/**
 * A page that has been drawn stays on the screen.
 *
 * Solid's `Suspense` goes back to its fallback each time something inside it waits for a first
 * answer, however small: a menu's entries, a filter's options, a panel's code. The router puts
 * every page in one such boundary, so any of them took the whole page away for a moment, with the
 * focus, the scroll positions and the open menus. Here the page waits once, for what its first
 * draw needs; from then on a part that loads late is drawn late, and nothing else moves (Solid 2
 * works this way). A part that wants a placeholder while it loads has a `Suspense` of its own.
 */
import { batch, getOwner, type Accessor, type JSX } from "solid-js"

/** What `Suspense` puts in the context of everything inside it (`solid-js`, `getSuspenseContext`). */
interface Boundary {
  /** Whether it shows its fallback; read each time it decides what to show. */
  inFallback: Accessor<boolean>
  /** Set to `true` each time it decides to show its content. */
  resolved: boolean
  /** One more read inside it waits, or one less. */
  readonly increment: () => void
  readonly decrement: () => void
}

const isBoundary = (value: unknown): value is Boundary =>
  typeof value === "object" && value !== null && "inFallback" in value && "resolved" in value

/** The nearest `Suspense` above the caller; Solid does not export the context's key. */
const nearestBoundary = (): Boundary | undefined => {
  const context = getOwner()?.context as Record<symbol, unknown> | null | undefined
  if (context === null || context === undefined) return undefined
  return Object.getOwnPropertySymbols(context)
    .map((key) => context[key])
    .find(isBoundary)
}

/** Tells a boundary that another page is in it, which it may wait for. */
const pages = new WeakMap<Boundary, () => void>()

const watch = (boundary: Boundary) => {
  const waiting = boundary.inFallback
  let resolved = boundary.resolved
  let shown = false
  boundary.inFallback = () => waiting() && !shown
  // Taken in the same step as the content is shown: a read may start before the page's effects run.
  Object.defineProperty(boundary, "resolved", {
    get: () => resolved,
    set: (value: boolean) => {
      resolved = value
      if (value) shown = true
    },
  })
  return () => {
    shown = false
    // Makes the boundary decide again, for this page: it may be showing its content already.
    batch(() => {
      boundary.increment()
      boundary.decrement()
    })
  }
}

/**
 * Called in a page's component: from its first draw on, the boundary around it keeps it on the
 * screen. The page after it may wait for its own first draw again.
 */
export const stayShown = (): void => {
  const boundary = nearestBoundary()
  if (boundary === undefined) return
  const next = pages.get(boundary) ?? watch(boundary)
  pages.set(boundary, next)
  next()
}

/**
 * The same for the content of a `Suspense` inside a page: a board, a task in a panel. Its
 * placeholder shows until the content is first drawn, and not again for what loads later in it.
 */
export const StayShown = (props: { children: JSX.Element }) => {
  stayShown()
  return <>{props.children}</>
}
