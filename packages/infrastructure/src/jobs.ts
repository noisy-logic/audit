/**
 * Background jobs on pg-boss. Enqueuing joins the caller's transaction, so a job exists only if the
 * command that created it commits.
 */
import {
  type EnqueueOptions,
  type JobData,
  type JobDefinition,
  Jobs,
  type JobRun,
  type WorkOptions,
} from "@audit/application/shared/jobs"
import { Cause, type Context, Effect, Layer, Redacted, Schema } from "effect"
import { SqlClient } from "effect/sql"
import { type Db as BossDb, PgBoss, type SendOptions } from "pg-boss"
import { APP_ROLE } from "./database.ts"

const encode = <J extends JobDefinition>(job: J, data: JobData<J>): object =>
  Schema.encodeUnknownSync(job.schema as Schema.Codec<unknown, unknown>)(data) as object

/** pg-boss SQL routed through the Effect SqlClient of the given fiber context (and its transaction). */
const transactionDb = (sql: SqlClient.SqlClient, context: Context.Context<never>): BossDb => ({
  executeSql: (text, values) =>
    Effect.runPromiseWith(context)(
      sql
        .unsafe<Record<string, unknown>>(text, values as ReadonlyArray<unknown>)
        .pipe(Effect.map((rows) => ({ rows: [...rows] }))),
    ),
})

/**
 * pg-boss keeps its schema in this database. The owner login (`setupUrl`) creates the schema,
 * the queues and the grants to `audit_app`; the runtime pool then starts as the app login (`url`).
 */
export const pgBossLayer = (options: {
  readonly url: Redacted.Redacted
  readonly setupUrl: Redacted.Redacted
  readonly jobs: ReadonlyArray<JobDefinition>
}) =>
  Layer.effect(
    Jobs,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const boss = yield* Effect.acquireRelease(
        Effect.promise(async () => {
          const setup = new PgBoss({
            connectionString: Redacted.value(options.setupUrl),
            schema: "pgboss",
            max: 2,
          })
          setup.on("error", (error) => console.error("pg-boss", error))
          await setup.start()
          try {
            const db = setup.getDb()
            // One query without parameters is one transaction: the lock holds until its end, so
            // servers starting together grant one after another. Postgres refuses two at once.
            await db.executeSql(`
              SELECT pg_advisory_xact_lock(hashtext('audit:pgboss-grants'));
              GRANT USAGE ON SCHEMA pgboss TO ${APP_ROLE};
              GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO ${APP_ROLE};
              GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA pgboss TO ${APP_ROLE};
              GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss TO ${APP_ROLE};`)
            for (const job of options.jobs) {
              const policy = {
                ...(job.retry === undefined
                  ? {}
                  : {
                      retryLimit: job.retry.retryLimit,
                      retryDelay: job.retry.retryDelaySeconds,
                      retryBackoff: true,
                      retryDelayMax: job.retry.retryDelayMaxSeconds,
                    }),
                ...(job.heartbeatSeconds === undefined
                  ? {}
                  : { heartbeatSeconds: job.heartbeatSeconds }),
              }
              if ((await setup.getQueue(job.name)) === null)
                await setup.createQueue(job.name, policy)
              // A queue made before its policy existed takes it on.
              else if (Object.keys(policy).length > 0) await setup.updateQueue(job.name, policy)
            }
          } finally {
            await setup.stop({ graceful: true, timeout: 30_000, close: true })
          }
          const boss = new PgBoss({
            connectionString: Redacted.value(options.url),
            schema: "pgboss",
            max: 4,
          })
          boss.on("error", (error) => console.error("pg-boss", error))
          await boss.start()
          return boss
        }),
        (boss) => Effect.promise(() => boss.stop({ graceful: true, timeout: 30_000, close: true })),
      )

      const send = <J extends JobDefinition>(
        job: J,
        data: JobData<J>,
        enqueueOptions: EnqueueOptions | undefined,
      ) =>
        Effect.gen(function* () {
          // The caller's fiber context carries its transaction connection, if any.
          const context = yield* Effect.context<never>()
          const sendOptions: SendOptions = { db: transactionDb(sql, context) }
          if (enqueueOptions?.startAfter !== undefined)
            sendOptions.startAfter = enqueueOptions.startAfter
          if (enqueueOptions?.singletonKey !== undefined)
            sendOptions.singletonKey = enqueueOptions.singletonKey
          if (enqueueOptions?.singletonSeconds !== undefined) {
            sendOptions.singletonSeconds = enqueueOptions.singletonSeconds
          }
          if (enqueueOptions?.group !== undefined) sendOptions.group = { id: enqueueOptions.group }
          if (enqueueOptions?.id !== undefined) sendOptions.id = enqueueOptions.id
          yield* Effect.promise(() => boss.send(job.name, encode(job, data), sendOptions))
        })

      return Jobs.of({
        enqueue: (job, data, enqueueOptions) => {
          const key = enqueueOptions?.singletonKey
          if (key === undefined || enqueueOptions?.singletonSeconds !== undefined)
            return send(job, data, enqueueOptions)
          // pg-boss enforces a key alone only on queues created with a policy, and ours are
          // standard queues: a job still waiting under the key is looked for here instead, under a
          // transaction lock on the key so concurrent callers queue one job between them.
          return sql
            .withTransaction(
              Effect.gen(function* () {
                yield* sql`select pg_advisory_xact_lock(hashtext(${job.name}), hashtext(${key}))`
                const waiting = yield* sql`
                  select 1 from pgboss.job
                  where name = ${job.name} and singleton_key = ${key} and state < 'active'
                  limit 1`
                if (waiting.length === 0) yield* send(job, data, enqueueOptions)
              }),
            )
            .pipe(Effect.orDie)
        },
        work: <J extends JobDefinition, R>(
          job: J,
          handler: (data: JobData<J>, run: JobRun) => Effect.Effect<void, unknown, R>,
          workOptions?: WorkOptions,
        ) =>
          Effect.gen(function* () {
            const context = yield* Effect.context<R>()
            const decode = Schema.decodeUnknownEffect(
              job.schema as Schema.Codec<JobData<J>, unknown>,
            )
            yield* Effect.promise(() =>
              boss.work(
                job.name,
                {
                  batchSize: workOptions?.batchSize ?? 1,
                  includeMetadata: true,
                  pollingIntervalSeconds: workOptions?.pollingIntervalSeconds ?? 2,
                  localConcurrency: workOptions?.concurrency ?? 1,
                  ...(workOptions?.perGroup === undefined
                    ? {}
                    : { localGroupConcurrency: workOptions.perGroup }),
                },
                async (batch) => {
                  // pg-boss waits a full polling interval after every batch, even with more jobs
                  // due: under `perGroup` a group's backlog would run one job per interval. A
                  // worker that just ran a batch looks again at once instead; it waits only once a
                  // fetch comes back empty. The busy workers of the queue are this one and others
                  // that will look again after their own batch anyway.
                  for (const worker of boss.getWipData()) {
                    if (worker.name === job.name && worker.count > 0) boss.notifyWorker(worker.id)
                  }
                  for (const item of batch) {
                    const exit = await Effect.runPromiseExitWith(context)(
                      decode(item.data).pipe(
                        Effect.flatMap((data) =>
                          handler(data, {
                            id: item.id,
                            singletonKey: item.singletonKey ?? undefined,
                            lastTry: item.retryCount >= item.retryLimit,
                          }),
                        ),
                        Effect.withSpan(`job ${job.name}`),
                      ),
                    )
                    // Throwing marks the job failed; pg-boss retries it per the queue policy.
                    if (exit._tag === "Failure") throw new Error(Cause.pretty(exit.cause))
                  }
                },
              ),
            )
          }),
        schedule: (job, cron, data, scheduleOptions) =>
          Effect.promise(() =>
            boss.schedule(job.name, cron, encode(job, data), {
              tz: "UTC",
              ...(scheduleOptions?.key === undefined ? {} : { key: scheduleOptions.key }),
              ...(scheduleOptions?.group === undefined
                ? {}
                : { group: { id: scheduleOptions.group } }),
            }),
          ),
        unschedule: (job, key) => Effect.promise(() => boss.unschedule(job.name, key)),
        scheduleKeys: (job) =>
          Effect.promise(() => boss.getSchedules(job.name)).pipe(
            Effect.map((schedules) => schedules.map((schedule) => schedule.key)),
          ),
        // pg-boss fails a claim that went stale only at its next supervise pass, then waits the retry
        // delay: here it is due again at once. Its next fetch counts a new try, so the stale
        // worker's completion, fenced on the try, cannot settle it.
        reclaim: (job) =>
          sql`
            update pgboss.job
            set state = 'retry', start_after = now(), heartbeat_on = null,
              output = '{"message": "its worker stopped"}'::jsonb
            where name = ${job.name} and state = 'active' and heartbeat_seconds is not null
              and heartbeat_on + heartbeat_seconds * interval '1 second' < now()
              and retry_count < retry_limit
            returning id`.pipe(
            Effect.map((rows) => rows.length),
            Effect.orDie,
          ),
      })
    }),
  )

export interface RecordedJob {
  readonly name: string
  readonly data: unknown
  readonly options: EnqueueOptions | undefined
}

export interface RecordingJobs {
  readonly enqueued: RecordedJob[]
  readonly layer: Layer.Layer<Jobs>
}

/** In-memory jobs for tests: records what was enqueued, never runs it. */
export const recordingJobs = (): RecordingJobs => {
  const enqueued: RecordedJob[] = []
  const layer = Layer.succeed(
    Jobs,
    Jobs.of({
      enqueue: (job, data, options) =>
        Effect.sync(() => void enqueued.push({ name: job.name, data, options })),
      work: () => Effect.void,
      schedule: () => Effect.void,
      unschedule: () => Effect.void,
      scheduleKeys: () => Effect.succeed([]),
      reclaim: () => Effect.succeed(0),
    }),
  )
  return { enqueued, layer }
}
