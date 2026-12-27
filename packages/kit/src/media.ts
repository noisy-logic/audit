import { createSignal, onCleanup, type Accessor } from "solid-js"

/** Whether a media query matches now, following it as the window changes. */
export const createMedia = (query: string): Accessor<boolean> => {
  const media = window.matchMedia(query)
  const [matches, setMatches] = createSignal(media.matches)
  const update = () => setMatches(media.matches)
  media.addEventListener("change", update)
  onCleanup(() => media.removeEventListener("change", update))
  return matches
}

/** Below the `md` breakpoint (768 px), where panels become sheets over the page. */
export const PHONE = "(max-width: 47.99rem)"
