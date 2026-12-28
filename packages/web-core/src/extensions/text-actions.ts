/**
 * Actions features offer on text, fields and items (`registerWebFeature`, `actions`), such as an
 * installed component's: on a selection or the whole text of an editor, a message being written,
 * a board's column, a channel, a task, a doc or a calendar. A screen asks `actionsFor(place)` and
 * lists them where that place has its menu; it never names the feature. What an action does with
 * a field's text (insert, replace) goes through the field, undoable there.
 */
import type { ActionPlace, ActionTarget, Readable } from "@audit/component-sdk/web"
import { createStore } from "../store.ts"

export interface FeatureAction {
  /** Unique among every feature's actions: `<feature>:<action>`. */
  readonly id: string
  /** Translated when called. */
  readonly label: () => string
  /** A Lucide icon name. */
  readonly icon: string
  readonly on: ReadonlyArray<ActionPlace>
  /** Whether it is offered now; follow it to list it live. */
  readonly shown: Readable<boolean>
  readonly run: (target: ActionTarget) => void
}

const registered = createStore<ReadonlyArray<FeatureAction>>([])

/** Every registered action, offered or not; `actionsFor` picks those of a place. */
export const featureActions: Readable<ReadonlyArray<FeatureAction>> = registered

/** The actions offered on `place` now, from `actions` (`featureActions.get()`). */
export const actionsFor = (
  actions: ReadonlyArray<FeatureAction>,
  place: ActionPlace,
): ReadonlyArray<FeatureAction> =>
  actions.filter((action) => action.on.includes(place) && action.shown.get())

/** Adds actions until the returned function is called. `registerWebFeature` calls it. */
export const registerFeatureTextActions = (added: ReadonlyArray<FeatureAction>): (() => void) => {
  if (added.length === 0) return () => {}
  registered.set([...registered.get(), ...added])
  // An action whose `shown` changes is listed again: the list is published anew.
  const stops = added.map((action) =>
    action.shown.subscribe(() => registered.set([...registered.get()])),
  )
  return () => {
    for (const stop of stops) stop()
    registered.set(registered.get().filter((action) => !added.includes(action)))
  }
}
