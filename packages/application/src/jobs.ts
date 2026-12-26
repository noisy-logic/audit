import type { JobDefinition } from "./shared/jobs.ts"
import { softDeleteRetentionJob, trailRetentionJob } from "./admin/retention.ts"
import { vaultImportJob } from "./vault/import.ts"
import { componentJob } from "./components/host.ts"
import { linkBackfillJob } from "./components/link-backfill.ts"
import { authCleanupJob } from "./auth/cleanup.ts"
import { purgeMessagesJob } from "./chat/retention.ts"
import { docsCompactJob } from "./docs/compaction.ts"
import { docFreshnessJob } from "./docs/freshness.ts"
import { orphanCleanupJob } from "./files/cleanup.ts"
import { inviteMailJob } from "./notifications/account-mail.ts"
import { deliverJobs } from "./notifications/notify.ts"
import { boardRebalance, boardsRebalanceJob } from "./projects/rebalance.ts"
import { reindexJob } from "./search/reindex.ts"
import { dueSoonJob, overdueJob } from "./tasks/reminders.ts"

/**
 * Core's background jobs; queues are created at start, for these and the jobs built-in features
 * declare (`featureJobDefinitions`).
 */
export const jobDefinitions: ReadonlyArray<JobDefinition> = [
  boardRebalance,
  boardsRebalanceJob,
  reindexJob,
  dueSoonJob,
  overdueJob,
  docFreshnessJob,
  docsCompactJob,
  orphanCleanupJob,
  purgeMessagesJob,
  trailRetentionJob,
  softDeleteRetentionJob,
  deliverJobs.email,
  deliverJobs.push,
  inviteMailJob,
  vaultImportJob,
  componentJob,
  linkBackfillJob,
  authCleanupJob,
]
