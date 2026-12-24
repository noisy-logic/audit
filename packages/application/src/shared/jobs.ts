/**
 * Background jobs. Enqueuing joins the caller's transaction, so a job exists only if the command
 * that created it commits.
 */
import { Context, type Effect, type Schema } from "effect"

export interface JobDefinition<Name extends string = string, S extends Schema.Top = Schema.Top> {
  readonly name: Name
  readonly schema: S
}

export const defineJob = <const Name extends string, S extends Schema.Top>(
  name: Name,
  schema: S,
): JobDefinition<Name, S> => ({ name, schema })

export type JobData<J extends JobDefinition> = J["schema"]["Type"]

export interface EnqueueOptions {
  readonly startAfter?: Date | number
  /** Alone: at most one job per key waiting to run; enqueuing again while one waits does nothing. */
  readonly singletonKey?: string
  /** Debounce: at most one job per key within this many seconds. */
  readonly singletonSeconds?: number
}

export interface JobsShape {
  /** Enqueues inside the current transaction when there is one. */
  readonly enqueue: <J extends JobDefinition>(
    job: J,
    data: JobData<J>,
    options?: EnqueueOptions,
  ) => Effect.Effect<void>
  /** Starts a worker; failures are logged and retried. */
  readonly work: <J extends JobDefinition, R>(
    job: J,
    handler: (data: JobData<J>) => Effect.Effect<void, unknown, R>,
    options?: { readonly batchSize?: number; readonly pollingIntervalSeconds?: number },
  ) => Effect.Effect<void, never, R>
  /**
   * Enqueues `job` on a cron schedule (UTC). A job has one schedule per `key` (none: the default
   * one); scheduling again under a key replaces it.
   */
  readonly schedule: <J extends JobDefinition>(
    job: J,
    cron: string,
    data: JobData<J>,
    options?: { readonly key?: string },
  ) => Effect.Effect<void>
  /** Removes the schedule of `job` under `key`. */
  readonly unschedule: (job: JobDefinition, key: string) => Effect.Effect<void>
  /** The keys `job` has schedules under. */
  readonly scheduleKeys: (job: JobDefinition) => Effect.Effect<ReadonlyArray<string>>
}

export class Jobs extends Context.Service<Jobs, JobsShape>()("@audit/application/Jobs") {}
