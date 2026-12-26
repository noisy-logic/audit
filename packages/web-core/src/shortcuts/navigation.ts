import { navigationEntries, type NavEntry } from "../navigation.ts"
import { openCommandPalette } from "../palette/store.ts"
import { registerShortcut } from "./keys.ts"

/**
 * `/` opens search and `g` then a letter goes to a main place (the registry's `goKey`s: `g h`
 * home, `g i` inbox, `g t` my tasks, `g c` chat, `g d` docs, `g p` projects). Never while
 * typing, in the editor, in a dialog or with a modifier. Shift is allowed for `/` only, for
 * keyboards that need it to type a slash. `navigate` moves the app to a path; `shown` leaves out
 * places the interface has no page for yet. Returns the function that removes the shortcuts.
 */
export const registerNavigationShortcuts = (
  navigate: (path: string) => void,
  shown: (entry: NavEntry) => boolean = () => true,
): (() => void) => {
  const search = registerShortcut({
    capture: true,
    keys: ["/"],
    run: (event) => {
      event.preventDefault()
      openCommandPalette()
    },
  })
  let places: ReadonlyArray<() => void> = []
  const registerPlaces = () => {
    for (const stop of places) stop()
    places = navigationEntries.get().flatMap((entry) =>
      entry.goKey === undefined || !shown(entry)
        ? []
        : [
            registerShortcut({
              capture: true,
              sequence: ["g", entry.goKey],
              run: () => navigate(entry.path),
            }),
          ],
    )
  }
  registerPlaces()
  const stopWatching = navigationEntries.subscribe(registerPlaces)
  return () => {
    stopWatching()
    search()
    for (const stop of places) stop()
  }
}
