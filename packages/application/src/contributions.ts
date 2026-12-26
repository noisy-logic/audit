/**
 * What core asks of whatever extends it, besides item types (`items.ts`): rankings fused into
 * search, work that follows an item's indexing, a person's data, what a new project gets, demo
 * data, sealed values a secret rotation re-seals, links between items that retention purges
 * together, background jobs and operator commands.
 *
 * Core never names what answers: it asks this registry. Built-in features that will become
 * components register here at start, each in one place, as a component would; the component
 * runtime registers what running components contribute through the public API. An entry stays
 * until the effect `register` returned runs (a component that stops).
 */
import type { Actor, CurrentActor } from "@audit/domain/actor"
import type { EntityType } from "@audit/domain/entity"
import type { EntityId, ProjectId, UserId } from "@audit/domain/ids"
import { Context, Effect, Layer, type Scope } from "effect"
import type { DemoSeed } from "./dev/seed-demo.ts"
import type { PasswordBreaches } from "./admin/passwords.ts"
import type { ComponentBundles, ComponentSchemas } from "./components/ports.ts"
import { withdrawComponentAccess } from "./components/personal.ts"
import type { AuthCipher, PasswordHasher } from "./identity/ports.ts"
import type { ApplicationServices } from "./services.ts"
import type { Sealed } from "./shared/secrets.ts"
import type { JobDefinition, JobRun } from "./shared/jobs.ts"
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

/** Runs in the transaction that indexed the items, so what it writes or enqueues goes with it. */
export interface IndexFollower {
  readonly indexed: (
    items: ReadonlyArray<IndexedRef>,
    reason: IndexReason,
  ) => Effect.Effect<void, never, ContributionServices>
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

export interface NewProject {
  readonly id: ProjectId
  readonly slug: string
  readonly name: string
  readonly createdBy: UserId
}

/** What a new project gets besides its board and channel, inside its creation. */
export interface ProjectProvisioner {
  readonly provision: (project: NewProject) => Effect.Effect<void, never, CommandServices>
}

export interface DemoContent {
  /** Rows of its content; a workspace holding any is not seeded again. */
  readonly count: Effect.Effect<number, never, ContributionServices>
  /** Adds its demo data after core's projects and before its channels, from the shared PRNG. */
  readonly seed: (input: DemoSeed) => Effect.Effect<void, unknown, ContributionServices>
}

/** Values sealed under the server secret outside core's and components' stores. */
export interface SealedValues {
  /** Its count's name in the rotation's audit entry, such as `feedTokens`. */
  readonly key: string
  /** What one value is, for messages and the summary: `feed token`. */
  readonly label: string
  /** The sealing purpose. */
  readonly purpose: string
  /** Every sealed value, locked for the rotation's transaction. */
  readonly list: Effect.Effect<
    ReadonlyArray<{ readonly id: string; readonly sealed: Sealed }>,
    never,
    ContributionServices
  >
  readonly update: (id: string, sealed: Sealed) => Effect.Effect<void, never, ContributionServices>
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

/** A background job with its handler and, optionally, a schedule (UTC cron). */
export interface FeatureJob {
  // The data type of each job is its own; the registry keeps them side by side.
  // oxlint-disable-next-line typescript/no-explicit-any
  readonly definition: JobDefinition<string, any>
  readonly run: (data: never, run: JobRun) => Effect.Effect<void, unknown, ContributionServices>
  readonly schedule?: string
}

/** Work that runs for as long as the server does on an instance that runs jobs. */
export interface BackgroundWork {
  readonly start: Effect.Effect<void, never, ContributionServices | Scope.Scope>
}

/** An operator command: `audit <name> [args…]`. */
export interface OperatorCommand {
  readonly name: string
  /** One line for `audit help`: `reembed   Drop embeddings and queue every item again`. */
  readonly usage: string
  readonly run: (
    args: ReadonlyArray<string>,
    print: (line: string) => void,
  ) => Effect.Effect<void, unknown, ContributionServices>
}

export interface ContributionSlots {
  readonly rankers: Ranker
  readonly indexFollowers: IndexFollower
  readonly personalData: PersonalData
  readonly projectProvisioners: ProjectProvisioner
  readonly demoContent: DemoContent
  readonly sealedValues: SealedValues
  readonly itemLinks: ItemLink
  readonly jobs: FeatureJob
  readonly backgroundWork: BackgroundWork
  readonly commands: OperatorCommand
}

export type ContributionSlot = keyof ContributionSlots

/** An entry and who contributed it: a feature's or a component's id. */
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
 * Tells every follower that `items` were indexed, in the caller's transaction, and announces them
 * (`ItemsIndexed`) with the caller's events once it commits.
 */
export const followIndexing = (items: ReadonlyArray<IndexedRef>, reason: IndexReason) =>
  Effect.gen(function* () {
    if (items.length === 0) return
    gatherIndexed((yield* CommandScope).events, items, reason)
    for (const follower of (yield* Contributions).all("indexFollowers")) {
      yield* follower.indexed(items, reason)
    }
  })

/**
 * Withdraws what lets `userId` in without a session: in every feature (`withdrawAccess`) and in
 * every installed component, from the tables its manifest declares (`sessionlessAccess`), so a
 * stopped or disabled one is covered too. Runs in the transaction revoking their credentials.
 */
export const withdrawAccess = (userId: UserId) =>
  Effect.gen(function* () {
    for (const data of (yield* Contributions).all("personalData")) {
      if (data.withdrawAccess !== undefined) yield* data.withdrawAccess(userId)
    }
    yield* withdrawComponentAccess(userId)
  })
