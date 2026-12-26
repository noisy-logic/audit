import type { Readable } from "./store.ts"

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)"

/** Whether the person asked the system for less motion. */
export const reducedMotion: Readable<boolean> = {
  get: () => window.matchMedia(REDUCED_MOTION).matches,
  subscribe: (listener) => {
    const query = window.matchMedia(REDUCED_MOTION)
    query.addEventListener("change", listener)
    return () => query.removeEventListener("change", listener)
  },
}
