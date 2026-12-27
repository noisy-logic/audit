/**
 * Background jobs. Enqueuing joins the caller's transaction, so a job exists only if the command
 * that created it commits.
 */
import { Context, type Effect, type Schema } from "effect"

/** How a failed job is retried; the queue default (2 tries at once) otherwise. */
export interface RetryPolicy {
  readonly retryLimit: number
  readonly retryDelaySeconds: number
  /** Doubles the delay after each try, up to this many seconds. */
  readonly retryDelayMaxSeconds: number
}

export interface JobDefinition<Name extends string = string, S extends Schema.Top = Schema.Top> {
  readonly name: Name
  readonly schema: S
  readonly retry?: RetryPolicy
  /**
   * A running job's claim not renewed for this many seconds (at least 10) belongs to a worker that
   * died; its worker renews it at half that. `reclaim` puts such a job back. Without it, the job
   * waits for the queue's 15-minute expiry.
   */
  readonly heartbeatSeconds?: number
}

export const defineJob = <const Name extends string, S extends Schema.Top>(
  name: Name,
  schema: S,
  retry?: RetryPolicy,
  heartbeatSeconds?: number,
): JobDefinition<Name, S> => ({
  name,
  schema,
  ...(retry === undefined ? {} : { retry }),
  ...(heartbeatSeconds === undefined ? {} : { heartbeatSeconds }),
})

export type JobData<J extends JobDefinition> = J["schema"]["Type"]

export interface EnqueueOptions {
  readonly startAfter?: Date | number
  /** Alone: at most one job per key waiting to run; enqueuing again while one waits does nothing. */
  readonly singletonKey?: string
  /** Debounce: at most one job per key within this many seconds. */
  readonly singletonSeconds?: number
  /** Jobs of one group can be capped together by a worker's `perGroup`. */
  readonly group?: string
  /** A UUID for the job; enqueuing again under an id already taken does nothing. */
  readonly id?: string
}

/** The job a worker is handling. */
export interface JobRun {
  /** Stays the same across its retries. */
  readonly id: string
  readonly singletonKey: string | undefined
  /** No retry follows if this try fails. */
  readonly lastTry: boolean
}

export interface WorkOptions {
  readonly batchSize?: number
  readonly pollingIntervalSeconds?: number
  /** Jobs handled at once on this instance; 1 by default. */
  readonly concurrency?: number
  /** Jobs of one `group` handled at once on this instance. */
  readonly perGroup?: number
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
    handler: (data: JobData<J>, run: JobRun) => Effect.Effect<void, unknown, R>,
    options?: WorkOptions,
  ) => Effect.Effect<void, never, R>
  /**
   * Enqueues `job` on a cron schedule (UTC). A job has one schedule per `key` (none: the default
   * one); scheduling again under a key replaces it.
   */
  readonly schedule: <J extends JobDefinition>(
    job: J,
    cron: string,
    data: JobData<J>,
    options?: { readonly key?: string; readonly group?: string },
  ) => Effect.Effect<void>
  /** Removes the schedule of `job` under `key`. */
  readonly unschedule: (job: JobDefinition, key: string) => Effect.Effect<void>
  /**
   * Puts back, due at once, the running jobs of `job` whose worker stopped renewing their claim
   * (`heartbeatSeconds`), as their next try; how many. A live worker renews its claim, so its job
   * is never taken, and the stale worker could not mark the new try done.
   */
  readonly reclaim: (job: JobDefinition) => Effect.Effect<number>
  /** The keys `job` has schedules under. */
  readonly scheduleKeys: (job: JobDefinition) => Effect.Effect<ReadonlyArray<string>>
}

export class Jobs extends Context.Service<Jobs, JobsShape>()("@audit/application/Jobs") {}
