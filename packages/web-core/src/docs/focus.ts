import { createStore, type Readable } from "../store.ts"

/** Focus mode is per session and not persisted: it hides chrome around the editor. */
const focused = createStore(false)

export const docFocus: Readable<boolean> = focused

export const setDocFocus = (on: boolean): void => focused.set(on)

export const toggleDocFocus = (): void => focused.set(!focused.get())
