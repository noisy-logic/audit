/**
 * Built-in features that will become components: calendar, the graph, the assistant. Each declares
 * what it contributes in one place (`defineFeature`), as a component's manifest and `register`
 * would, and `featureLayer` registers it in the registries a running component reaches through
 * its host (`ItemResolvers`, `Contributions`). Core asks those registries and never names a
 * feature; the server lists the features it runs in one registration file.
 */
import { Context, Effect, Layer } from "effect"
import {
  type ContributionSlot,
  type ContributionSlots,
  Contributions,
  type FeatureJob,
} from "./contributions.ts"
import { type ItemResolver, ItemResolvers } from "./items.ts"
import type { JobDefinition } from "./shared/jobs.ts"

type WithOwnValue<V, Own> = V extends (...args: infer A) => Effect.Effect<infer X, infer E, infer R>
  ? (...args: A) => Effect.Effect<X, E, R | Own>
  : V extends Effect.Effect<infer X, infer E, infer R>
    ? Effect.Effect<X, E, R | Own>
    : V

/** `T` with each effect it returns or holds also needing `Own`, the feature's own services. */
export type WithOwn<T, Own> = { readonly [K in keyof T]: WithOwnValue<T[K], Own> }

export interface Feature<Own = never> {
  /** As a component's id: what its contributions are registered under. */
  readonly id: string
  /** Resolvers of the entity types it owns, built from its own services. */
  readonly items?: Effect.Effect<ReadonlyArray<ItemResolver>, never, Own>
  readonly contributes?: {
    readonly [K in ContributionSlot]?: ReadonlyArray<WithOwn<ContributionSlots[K], Own>>
  }
}

/** Types a feature's declaration; returns it unchanged. */
export const defineFeature = <Own>(feature: Feature<Own>): Feature<Own> => feature

/**
 * `entry` with `context` behind every effect it returns or holds: the feature's own services where
 * the caller has none, so a caller (a test) that provides one of them is the one used.
 */
const provideEntry = <T extends object>(entry: T, context: Context.Context<never>): T =>
  Object.fromEntries(
    Object.entries(entry).map(([key, value]) => [
      key,
      typeof value === "function"
        ? (...args: ReadonlyArray<unknown>) => {
            const result: unknown = value(...args)
            return Effect.isEffect(result) ? behind(result, context) : result
          }
        : Effect.isEffect(value)
          ? behind(value, context)
          : value,
    ]),
  ) as T

const behind = <A, E, R>(effect: Effect.Effect<A, E, R>, context: Context.Context<never>) =>
  Effect.updateContext(effect as Effect.Effect<A, E>, (caller: Context.Context<never>) =>
    Context.merge(context, caller),
  )

/**
 * Registers `feature` for the life of the process, its effects given its own services (`Own`)
 * from the layer that provides them.
 */
export const featureLayer = <Own>(feature: Feature<Own>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const context = (yield* Effect.context<Own>()) as Context.Context<never>
      const resolvers = yield* ItemResolvers
      if (feature.items !== undefined) {
        // Registered for the life of the process: nothing removes a built-in feature.
        for (const resolver of yield* feature.items)
          yield* Effect.asVoid(resolvers.register(resolver))
      }
      const contributions = yield* Contributions
      const slots = Object.entries(feature.contributes ?? {}) as ReadonlyArray<
        [ContributionSlot, ReadonlyArray<object>]
      >
      for (const [slot, entries] of slots) {
        for (const entry of entries) {
          yield* Effect.asVoid(
            contributions.register(
              slot,
              feature.id,
              provideEntry(entry, context) as ContributionSlots[typeof slot],
            ),
          )
        }
      }
    }),
  )

/** The jobs `features` handle, for the queues made at start. */
export const featureJobDefinitions = (
  features: ReadonlyArray<Feature<never> | Feature<unknown>>,
): ReadonlyArray<JobDefinition> =>
  features.flatMap((feature) =>
    ((feature.contributes?.jobs ?? []) as ReadonlyArray<FeatureJob>).map((job) => job.definition),
  )
