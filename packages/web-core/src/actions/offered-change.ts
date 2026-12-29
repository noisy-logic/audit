/**
 * When the components' actions (`contributes.actions`) a menu lists change: they come a moment
 * after the first menu asks (`offeredActions` of `actions/entity.ts` loads their registry then),
 * and come and go after. Apart from both, so the app's frame follows it without either.
 */
import { createStore, type Readable } from "../store.ts"

const changes = createStore(0)

/** Changes when the components' actions come, go or change whether they are offered. */
export const offeredActionsChange: Readable<number> = changes

/** Says the components' actions changed. */
export const offeredActionsChanged = () => changes.set(changes.get() + 1)
