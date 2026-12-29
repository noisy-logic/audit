/**
 * Adopting a built-in feature into the component that replaces it. The core migration that retires
 * the feature moves its tables into `component_<id>` (with `alter table … set schema`) and grants
 * nothing else; then, after the migrations and before the server listens, this step stores the
 * bundled package as the system's and records the migrations whose work the move already did
 * (its `baseline`) with their real hashes, so a fresh install (which runs them) and an upgraded
 * database end in the same schema. It runs under the core migrations' lock, once per component,
 * also with `COMPONENTS=false`: the data is the component's from then on, whether or not it runs.
 * Each adoption leaves a `component.adopted` audit entry by the system. The adoption commits
 * marked unrecorded, and the entry is written together with clearing that mark: a crash between
 * the two leaves the entry for the next start, never loses it.
 *
 * A database whose workspace is not set up yet has nothing to adopt: what the core migrations
 * made for the feature (an empty schema, its registry rows) is dropped instead, and no row is
 * written. A fresh install so holds no component nobody chose; the setup turns on the ones its
 * owner picks, and the store the others later. Where anything someone made may be in it (people,
 * a package, a row in its tables: a restore under way), nothing is dropped and an error is
 * logged. Without that schema (dropped so, or purged) nothing is adopted either.
 *
 * The ids of built-in features are reserved for their bundled component. A row of someone else's
 * package with that id (one installed before the reservation) is refused loudly: it is left
 * disabled with the reason, an error is logged at every start and an audit entry written once,
 * and the server starts without the feature.
 */
import { CurrentActor } from "@audit/domain/actor"
import { compareVersions, parseVersion, type Version } from "@audit/domain/components/semver"
import { ValidationError } from "@audit/domain/errors"
import { Effect } from "effect"
import { Transactions } from "../shared/transactions.ts"
import { writeTrail } from "../trail.ts"
import { inspectPackage } from "./package.ts"
import {
  type AdoptionTransaction,
  ComponentBundles,
  ComponentSchemas,
  ComponentStore,
} from "./ports.ts"

export interface Adoption {
  /**
   * The component's id, which its package's manifest must carry. Its package is the newest
   * `<id>-<version>.zip` in the bundled components folder (`COMPONENTS_DIR`).
   */
  readonly componentId: string
  /** Its migrations the core migration already did by moving the feature's tables. */
  readonly baseline: ReadonlyArray<string>
  /**
   * Whether it starts enabled: a constant, or a query run as the owner after the move answering
   * one row with a boolean `enabled` (such as whether the workspace holds any of its data).
   */
  readonly enabled: boolean | string
  /**
   * What SQL alone cannot move (values core sealed, rows that need the component's own row),
   * done in the adoption's transaction once its baseline is recorded. It runs only where the
   * core migration moved the data, once: a crash before the adoption commits leaves it all for
   * the next start.
   */
  readonly move?: (tx: AdoptionTransaction) => Promise<void>
}

/** The newest `<id>-<version>.zip` among the bundled packages' file names, by its version. */
export const bundleOf = (files: ReadonlyArray<string>, componentId: string): string | undefined => {
  let best: { readonly file: string; readonly version: Version } | undefined
  for (const file of files) {
    if (!file.startsWith(`${componentId}-`) || !file.endsWith(".zip")) continue
    const version = parseVersion(file.slice(componentId.length + 1, -".zip".length))
    if (version === null) continue
    if (best === undefined || compareVersions(version, best.version) > 0) best = { file, version }
  }
  return best?.file
}

/** Adopts each feature whose component has no row yet; returns the ids it adopted now. */
export const adoptBundledComponents = (adoptions: ReadonlyArray<Adoption>, appVersion: string) =>
  Effect.gen(function* () {
    const bundles = yield* ComponentBundles
    const schemas = yield* ComponentSchemas
    const store = yield* ComponentStore
    const transactions = yield* Transactions
    const adopted: Array<string> = []
    const files = adoptions.length === 0 ? [] : yield* bundles.list()
    for (const adoption of adoptions) {
      const name = bundleOf(files, adoption.componentId)
      const file = name === undefined ? undefined : yield* bundles.open(name)
      if (name === undefined || file === undefined) {
        return yield* new ValidationError({
          message: `No ${adoption.componentId}-<version>.zip is in the bundled components folder: ${adoption.componentId} cannot take over its data`,
        })
      }
      const inspected = yield* inspectPackage(file, appVersion)
      if (inspected.manifest.id !== adoption.componentId) {
        return yield* new ValidationError({
          message: `${name} is ${inspected.manifest.id}, not ${adoption.componentId}`,
        })
      }
      const outcome = yield* schemas.adopt(inspected, {
        baseline: adoption.baseline,
        enabled: adoption.enabled,
        files: inspected.migrations,
        move: adoption.move,
      })
      if (outcome._tag === "Refused") {
        yield* Effect.logError(`Adopting ${adoption.componentId} was refused: ${outcome.reason}`)
        if (outcome.first) {
          yield* writeTrail({
            action: "component.adoption_refused",
            details: { componentId: adoption.componentId, reason: outcome.reason },
          })
        }
        continue
      }
      if (outcome._tag === "Deferred") {
        yield* Effect.logError(
          `What the core migrations made for ${adoption.componentId} was kept on a database with no workspace: ${outcome.reason}`,
        )
        continue
      }
      if (outcome._tag === "Absent" || outcome._tag === "Released") continue
      // Now or at an earlier start whose entry a crash cut off.
      yield* transactions.withTransaction(
        Effect.gen(function* () {
          const unrecorded = yield* store.takeUnrecordedAdoption(inspected.manifest.id)
          if (unrecorded === undefined) return
          yield* writeTrail({
            action: "component.adopted",
            details: {
              componentId: adoption.componentId,
              version: unrecorded.version,
              sha256: unrecorded.sha256,
              baseline: adoption.baseline,
            },
          })
        }),
      )
      if (outcome._tag === "Adopted") {
        adopted.push(adoption.componentId)
        yield* Effect.logInfo(
          `Adopted the built-in feature's data as component ${adoption.componentId}`,
        )
      }
    }
    return adopted
  }).pipe(Effect.provideService(CurrentActor, { _tag: "system", reason: "components" }))
