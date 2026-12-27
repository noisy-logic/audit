/**
 * What core asks of whatever extends it, besides item types (`items.ts`): rankings fused into
 * search and a person's data.
 *
 * Core never names what answers: it asks this registry. The component runtime registers what
 * running components contribute through the public API. An entry stays until the effect
 * `register` returned runs (a component that stops).
 */
import type { Actor, CurrentActor } from "@audit/domain/actor"
import type { EntityType } from "@audit/domain/entity"
import type { EntityId, UserId } from "@audit/domain/ids"
import { Context, Effect, Layer } from "effect"
import type { PasswordBreaches } from "./admin/passwords.ts"
import type { ComponentBundles, ComponentSchemas } from "./components/ports.ts"
import { withdrawComponentAccess } from "./components/personal.ts"
import type { AuthCipher, PasswordHasher } from "./identity/ports.ts"
import type { ApplicationServices } from "./services.ts"
import { CommandScope } from "./trail.ts"
import { gatherIndexed } from "./search/indexed-events.ts"

/**
 * What a contribution may use of core, as whoever is acting: every persistence port and the shared
 * services, not the ones only sign-in and component installs use.
 */
export type ContributionServices =
  | Exclude<
      ApplicationServices,
      ComponentSchemas | ComponentBundles | PasswordHasher | AuthCipher | PasswordBreaches
    >
  | CurrentActor

/** Inside a command's transaction: its audit entries and events go with the change. */
export type CommandServices = ContributionServices | CommandScope

/**
 * Rankings of core items for one search, each ids best first and fused on its own: one per source
 * (several running components answer through one ranker).
 */
export interface Ranker {
  readonly rank: (input: {
    /** `null` for the server itself. */
    readonly userId: UserId | null
    readonly text: string
    readonly limit: number
  }) => Effect.Effect<ReadonlyArray<ReadonlyArray<string>>, never, ContributionServices>
}

/**
 * Why items were indexed: their content changed, a reindex rebuilt them, or they came back from
 * the trash with their project or their parent.
 */
export type IndexReason = "changed" | "reindex" | "restored"

export interface IndexedRef {
  readonly id: EntityId
  readonly type: EntityType
}

/** A person's data kept outside core's tables. */
export interface PersonalData {
  /** Deletes or anonymises it, inside the member's deletion. */
  readonly erase: (userId: UserId) => Effect.Effect<void, never, CommandServices>
  /**
   * Top-level sections of the person's export (`events`), what `viewer` may see. Keys are the
   * contributor's own and never core's.
   */
  readonly export: (
    viewer: Actor,
    userId: UserId,
  ) => Effect.Effect<Readonly<Record<string, unknown>>, never, ContributionServices>
  /**
   * Withdraws what lets the person in without a session (a feed token): when they are deactivated
   * and when their credentials are revoked.
   */
  readonly withdrawAccess?: (userId: UserId) => Effect.Effect<void, never, CommandServices>
}

/**
 * A column naming another item besides `parent_id`: retention purges an item with everything
 * linked under it, or keeps the whole group while one of them is live. Identifiers, not SQL.
 */
export interface ItemLink {
  /** A table, optionally qualified by its schema: `component_rooms.bookings`. */
  readonly table: string
  readonly parent: string
  readonly child: string
}

export interface ContributionSlots {
  readonly rankers: Ranker
  readonly personalData: PersonalData
}

export type ContributionSlot = keyof ContributionSlots

/** An entry and who contributed it: the components' runtime. */
export type Contributed<K extends ContributionSlot> = ContributionSlots[K] & {
  readonly owner: string
}

export interface ContributionsShape {
  /** Adds an entry; the returned effect removes it again. */
  readonly register: <K extends ContributionSlot>(
    slot: K,
    owner: string,
    entry: ContributionSlots[K],
  ) => Effect.Effect<Effect.Effect<void>>
  /** The entries of a slot, in the order they were registered. */
  readonly all: <K extends ContributionSlot>(slot: K) => ReadonlyArray<Contributed<K>>
}

export class Contributions extends Context.Service<Contributions, ContributionsShape>()(
  "@audit/application/Contributions",
) {}

/** An empty registry; one per process. */
export const makeContributions = (): ContributionsShape => {
  const slots = new Map<ContributionSlot, Array<{ readonly owner: string }>>()
  return {
    register: (slot, owner, entry) =>
      Effect.sync(() => {
        const contributed = { ...entry, owner }
        const list = slots.get(slot) ?? []
        list.push(contributed)
        slots.set(slot, list)
        return Effect.sync(() => {
          const current = slots.get(slot) ?? []
          slots.set(
            slot,
            current.filter((item) => item !== contributed),
          )
        })
      }),
    all: <K extends ContributionSlot>(slot: K) =>
      (slots.get(slot) ?? []) as unknown as ReadonlyArray<Contributed<K>>,
  }
}

export const contributionsLayer = Layer.sync(Contributions, makeContributions)

/** Each contributor's ranking of core items for a query, in registration order. */
export const contributedRankings = (input: {
  readonly userId: UserId | null
  readonly text: string
  readonly limit: number
}) =>
  Effect.gen(function* () {
    const rankers = (yield* Contributions).all("rankers")
    const rankings = yield* Effect.forEach(rankers, (ranker) => ranker.rank(input))
    return rankings.flat().filter((ranking) => ranking.length > 0)
  })

/**
 * Announces that `items` were indexed (`ItemsIndexed`) with the caller's events once its
 * transaction commits.
 */
export const followIndexing = (items: ReadonlyArray<IndexedRef>, reason: IndexReason) =>
  Effect.gen(function* () {
    if (items.length === 0) return
    gatherIndexed((yield* CommandScope).events, items, reason)
  })

/**
 * Withdraws what lets `userId` in without a session: in every running component's contribution
 * (`withdrawAccess`) and in every installed component, from the tables its manifest declares
 * (`sessionlessAccess`), so a
 * stopped or disabled one is covered too. Runs in the transaction revoking their credentials.
 */
export const withdrawAccess = (userId: UserId) =>
  Effect.gen(function* () {
    for (const data of (yield* Contributions).all("personalData")) {
      if (data.withdrawAccess !== undefined) yield* data.withdrawAccess(userId)
    }
    yield* withdrawComponentAccess(userId)
  })
