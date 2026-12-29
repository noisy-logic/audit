/**
 * When what the components add to a menu changes: their actions (`contributes.actions`) come a
 * moment after the first menu asks (`offeredActions` of `actions/entity.ts` loads their registry
 * then), their menu entries (`contributes.menus`) as their code registers, and both come and go
 * after. Apart from both, so the app's frame follows it without either.
 */
import { createStore, type Readable } from "../store.ts"

const changes = createStore(0)

/** Changes when the components' actions or menu entries come, go or change whether offered. */
export const offeredActionsChange: Readable<number> = changes

/** Says the components' actions changed. */
export const offeredActionsChanged = () => changes.set(changes.get() + 1)
