import type { MaintenanceJobStatus } from "@audit/domain/admin/schema"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { holds, maintenanceQuery, reindexStatusQuery } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { formatDateTime } from "@audit/web-core/format"
import { sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { Show } from "solid-js"
import { Allowed, applyChange, SettingsScreen } from "../settings/frame.tsx"

const jobText = (job: MaintenanceJobStatus, done: (count: number) => string) =>
  job.state === "queued"
    ? t`Queued. This page updates when it finishes.`
    : job.state === "done" && job.completedAt !== null
      ? `${done(job.count ?? 0)} ${formatDateTime(job.completedAt)}`
      : t`Not run yet.`

/** Maintenance: the server's health, the search index and the housekeeping jobs. */
export const AdminMaintenancePage = () => {
  const queryClient = useQueryClient()
  const session = useQuery(() => sessionQuery)
  const jobs = useQuery(() => ({
    ...maintenanceQuery,
    refetchInterval: (query) =>
      query.state.data?.rebalance.state === "queued" ||
      query.state.data?.compaction.state === "queued"
        ? 3000
        : false,
  }))
  const reindex = useQuery(() => ({
    ...reindexStatusQuery,
    refetchInterval: (query) => (query.state.data?.state === "queued" ? 3000 : false),
  }))
  const health = useQuery(() => ({
    queryKey: ["readyz"] as const,
    queryFn: async () => (await fetch("/readyz")).ok,
    refetchInterval: 30_000,
  }))
  const queue = (request: () => Promise<unknown>, key: ReadonlyArray<string>, success: string) =>
    void applyChange(
      () => request().then(() => queryClient.invalidateQueries({ queryKey: key })),
      success,
    )

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Maintenance`}>
      <SettingsScreen
        title={t`Maintenance`}
        description={t`The server's health and the jobs that keep it fast.`}
      >
        <SettingsSection
          title={t`System health`}
          description={t`Whether the server and its database answer.`}
        >
          <SettingsRow label={t`Server`}>
            <Show when={health.data !== undefined} fallback={<Skeleton class="h-5 w-20" />}>
              <Badge tone={health.data === true ? "success" : "danger"} dot>
                {health.data === true ? t`Ready` : t`Not ready`}
              </Badge>
            </Show>
          </SettingsRow>
        </SettingsSection>
        <SettingsSection
          title={t`Search index`}
          description={t`Rebuild it if search misses things you know are there.`}
        >
          <SettingsRow
            label={t`Rebuild search index`}
            description={
              reindex.data === undefined
                ? undefined
                : reindex.data.state === "queued"
                  ? t`Rebuild queued. This page updates when it finishes.`
                  : reindex.data.state === "done"
                    ? t`Search index rebuilt for ${reindex.data.updated ?? 0} items.`
                    : t`Not run yet.`
            }
          >
            <Button
              disabled={reindex.data?.state === "queued"}
              onClick={() =>
                queue(
                  () => callApi((api) => api.search.reindex()),
                  reindexStatusQuery.queryKey,
                  t`Rebuild queued`,
                )
              }
            >
              {t`Rebuild`}
            </Button>
          </SettingsRow>
        </SettingsSection>
        <SettingsSection
          title={t`Housekeeping`}
          description={t`Safe to run at any time; people can keep working.`}
        >
          <SettingsRow
            label={t`Board positions`}
            description={
              jobs.data === undefined
                ? undefined
                : jobText(jobs.data.rebalance, (count) => t`Rebalanced ${count} boards.`)
            }
          >
            <Button
              disabled={jobs.data?.rebalance.state === "queued"}
              onClick={() =>
                queue(
                  () => callApi((api) => api.admin.rebalanceBoards()),
                  maintenanceQuery.queryKey,
                  t`Rebalance queued`,
                )
              }
            >
              {t`Rebalance all boards`}
            </Button>
          </SettingsRow>
          <SettingsRow
            label={t`Doc compaction`}
            description={
              jobs.data === undefined
                ? undefined
                : jobText(jobs.data.compaction, (count) => t`Compacted ${count} docs.`)
            }
          >
            <Button
              disabled={jobs.data?.compaction.state === "queued"}
              onClick={() =>
                queue(
                  () => callApi((api) => api.admin.compactDocs()),
                  maintenanceQuery.queryKey,
                  t`Compaction queued`,
                )
              }
            >
              {t`Compact docs`}
            </Button>
          </SettingsRow>
        </SettingsSection>
      </SettingsScreen>
    </Allowed>
  )
}
