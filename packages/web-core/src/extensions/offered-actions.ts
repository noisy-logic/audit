/**
 * The actions offered on a place for an item a component shows (`context.actionsFor`), loaded
 * with the first component that asks: pages that show no component's item never download it.
 */
import type {
  ActionOn,
  ActionPlace,
  OfferedAction,
  OpenItem,
  Readable,
} from "@audit/component-sdk/web"
import { actionsFor, type FeatureAction, featureActions } from "./text-actions.ts"

/** The actions offered on `place`, followed live: each runs on `on`, with the project open now. */
export const offeredActions = (
  place: ActionPlace,
  on: ActionOn,
  project: () => OpenItem | null,
): Readable<ReadonlyArray<OfferedAction>> => {
  // The same list while no action came, went or changed whether it is offered.
  let seen: ReadonlyArray<FeatureAction> | undefined
  let offered: ReadonlyArray<OfferedAction> = []
  return {
    get: () => {
      const all = featureActions.get()
      if (all !== seen) {
        seen = all
        offered = actionsFor(all, place).map((action) => ({
          id: action.id,
          label: action.label(),
          icon: action.icon,
          run: () =>
            action.run({
              place,
              item: on.item,
              project: project(),
              field: null,
              ...(on.period === undefined ? {} : { period: on.period }),
            }),
        }))
      }
      return offered
    },
    subscribe: featureActions.subscribe,
  }
}
