/**
 * Admin maintenance: on-demand runs of the background jobs that also run daily, and their latest
 * status. Each request and each completion is a trail entry; status reads the latest of each.
 */
import {
  type MaintenanceJobStatus,
  MaintenanceQueued,
  type MaintenanceStatus,
} from "@audit/domain/admin/schema"
import { Jobs } from "../shared/jobs.ts"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { docsCompactJob } from "../docs/compaction.ts"
import { boardsRebalanceJob } from "../projects/rebalance.ts"
import { record } from "../trail.ts"
import { AdminReads } from "./ports.ts"

const requireSettings = () =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireCapability("workspace.settings")
  })

export const requestRebalanceBoards = Command.make("maintenance.rebalance_boards", {
  input: Schema.Struct({}),
  output: MaintenanceQueued,
  authorize: requireSettings,
  run: () =>
    Effect.gen(function* () {
      const jobs = yield* Jobs
      yield* record({ action: "board.rebalance_requested" })
      yield* jobs.enqueue(boardsRebalanceJob, {}, { singletonKey: "boards.rebalance" })
      return { queued: true as const }
    }),
})

export const requestDocCompaction = Command.make("maintenance.compact_docs", {
  input: Schema.Struct({}),
  output: MaintenanceQueued,
  authorize: requireSettings,
  run: () =>
    Effect.gen(function* () {
      const jobs = yield* Jobs
      yield* record({ action: "docs.compaction_requested" })
      yield* jobs.enqueue(docsCompactJob, {}, { singletonKey: "docs.compact" })
      return { queued: true as const }
    }),
})

/**
 * A maintenance job's status from its trail marks: queued until a completion recorded after the
 * latest request exists. Features report their own jobs' the same way.
 */
export const maintenanceJobStatus = (requestedAction: string, doneAction: string) =>
  Effect.gen(function* () {
    const reads = yield* AdminReads
    const requested = yield* reads.findLatestTrailCount(requestedAction)
    const done = yield* reads.findLatestTrailCount(doneAction)
    if (requested === undefined) {
      const idle: MaintenanceJobStatus = {
        state: "idle",
        requestedAt: null,
        completedAt: null,
        count: null,
      }
      return idle
    }
    if (done !== undefined && done.seq > requested.seq) {
      const finished: MaintenanceJobStatus = {
        state: "done",
        requestedAt: requested.at,
        completedAt: done.at,
        count: done.count,
      }
      return finished
    }
    const queued: MaintenanceJobStatus = {
      state: "queued",
      requestedAt: requested.at,
      completedAt: null,
      count: null,
    }
    return queued
  })

export const maintenanceStatus = Effect.gen(function* () {
  yield* requireSettings()
  const status: MaintenanceStatus = {
    rebalance: yield* maintenanceJobStatus("board.rebalance_requested", "board.rebalanced_all"),
    compaction: yield* maintenanceJobStatus("docs.compaction_requested", "docs.compacted"),
  }
  return status
})
