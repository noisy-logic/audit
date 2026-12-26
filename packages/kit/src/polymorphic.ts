import type { JSX } from "solid-js"

/**
 * What a Kobalte trigger hands to the element the caller renders for it: handlers, ARIA state and
 * the ref it measures. Spread it on a native button (or a kit button, which forwards it).
 */
export type TriggerProps = Omit<JSX.HTMLAttributes<HTMLElement>, "ref"> & {
  ref?: (element: HTMLElement) => void
}

/** Renders a trigger element from Kobalte's props. */
export type TriggerRender = (props: TriggerProps) => JSX.Element
