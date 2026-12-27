import type { MaintenanceJobStatus } from "@audit/domain/admin/schema"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { ConfirmDialog } from "@audit/kit/dialog"
import { Input } from "@audit/kit/field"
import { MetricGroup, MetricTile } from "@audit/kit/metric"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { downloadPost, holds, maintenanceQuery, reindexStatusQuery } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { formatBytes, formatDateTime } from "@audit/web-core/format"
import { i18n } from "@audit/web-core/i18n"
import { adminEmailQuery, adminStorageQuery, keys, sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import Download from "lucide-solid/icons/download"
import Send from "lucide-solid/icons/send"
import { createSignal, createUniqueId, Show } from "solid-js"
import { Allowed, applyChange, LoadFailed, SettingsScreen, usePending } from "../settings/frame.tsx"

const settingsRight = (me: Parameters<typeof holds>[0]) => holds(me, "workspace.settings")

/** Email: whether the server can send mail, and a test message to check it. */
export const AdminEmailPage = () => {
  const session = useQuery(() => sessionQuery)
  const status = useQuery(() => adminEmailQuery)
  const toId = createUniqueId()
  const [to, setTo] = createSignal("")
  const [pending, run] = usePending()

  return (
    <Allowed when={settingsRight(session.data ?? undefined)} title={t`Email`}>
      <SettingsScreen
        title={t`Email`}
        description={t`Mail delivery for invites, password resets and notifications.`}
      >
        <SettingsSection
          title={t`Delivery`}
          description={t`Configured on the server through environment settings.`}
        >
          <SettingsRow label={t`Status`}>
            <Show when={status.data} fallback={<Skeleton class="h-5 w-24" />}>
              {(data) => (
                <Badge tone={data().enabled ? "success" : "warning"} dot>
                  {data().enabled ? t`Enabled` : t`Not configured`}
                </Badge>
              )}
            </Show>
          </SettingsRow>
        </SettingsSection>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void run(() =>
              applyChange(
                () => callApi((api) => api.admin.emailTest({ payload: { to: to().trim() } })),
                t`Test email sent to ${to().trim()}`,
              ),
            )
          }}
        >
          <SettingsSection
            title={t`Send a test email`}
            description={t`Checks that the server can deliver mail to an address you choose.`}
            footer={
              <Button
                type="submit"
                variant="primary"
                icon={Send}
                disabled={status.data?.enabled !== true}
                loading={pending()}
              >
                {t`Send test email`}
              </Button>
            }
          >
            <SettingsRow label={t`Recipient`} for={toId}>
              <Input
                id={toId}
                type="email"
                required
                class="sm:w-72"
                value={to()}
                onInput={(event) => setTo(event.currentTarget.value)}
              />
            </SettingsRow>
          </SettingsSection>
        </form>
      </SettingsScreen>
    </Allowed>
  )
}

/** Storage: what files take, cleaning up orphans, and taking the workspace's data away. */
export const AdminStoragePage = () => {
  const queryClient = useQueryClient()
  const session = useQuery(() => sessionQuery)
  const storage = useQuery(() => adminStorageQuery)
  const [cleaning, setCleaning] = createSignal(false)
  const [exporting, exportRun] = usePending()
  const [vaulting, vaultRun] = usePending()

  return (
    <Allowed when={settingsRight(session.data ?? undefined)} title={t`Storage`}>
      <SettingsScreen
        title={t`Storage`}
        description={t`Files, their limits, and copies of the workspace's data.`}
      >
        <Show
          when={!storage.isError}
          fallback={<LoadFailed onRetry={() => void storage.refetch()} />}
        >
          <Show when={storage.data} fallback={<Skeleton class="h-28 w-full rounded-lg" />}>
            {(data) => (
              <>
                <MetricGroup>
                  <MetricTile
                    label={t`Used`}
                    value={formatBytes(i18n.locale, data().usedBytes)}
                    unit={t`of ${formatBytes(i18n.locale, data().quotaBytes)}`}
                  />
                  <MetricTile
                    label={t`Upload limit`}
                    value={formatBytes(i18n.locale, data().uploadLimitBytes)}
                  />
                  <MetricTile label={t`Deleted files`} value={String(data().softDeletedFiles)} />
                </MetricGroup>
                <SettingsSection
                  title={t`Files to review`}
                  description={t`Orphaned files belong to nothing any more: no task, doc or message links them.`}
                >
                  <SettingsRow
                    label={t`Orphaned files: ${data().orphanedFiles}`}
                    description={data().orphanedFiles === 0 ? t`Nothing to clean up` : undefined}
                  >
                    <Button
                      variant="secondary-destructive"
                      disabled={data().orphanedFiles === 0}
                      onClick={() => setCleaning(true)}
                    >
                      {t`Remove orphaned files`}
                    </Button>
                  </SettingsRow>
                </SettingsSection>
              </>
            )}
          </Show>
        </Show>
        <SettingsSection
          title={t`Export`}
          description={t`Copies of the workspace's data. Keep them as safe as the server itself.`}
        >
          <SettingsRow
            label={t`Workspace records`}
            description={t`Every workspace record as JSON Lines, for backups and moving servers.`}
          >
            <Button
              icon={Download}
              loading={exporting()}
              onClick={() =>
                void exportRun(() =>
                  applyChange(
                    () => downloadPost("/api/admin/export", "workspace-export.jsonl"),
                    t`Export downloaded`,
                  ),
                )
              }
            >
              {t`Download export`}
            </Button>
          </SettingsRow>
          <SettingsRow
            label={t`Docs as a vault`}
            description={t`Every doc you can read as Markdown files in folders, to open in Obsidian. Import a vault from a project's docs.`}
          >
            <Button
              icon={Download}
              loading={vaulting()}
              onClick={() =>
                void vaultRun(() =>
                  applyChange(
                    () => downloadPost("/api/vault/export", "vault.zip"),
                    t`Vault downloaded`,
                  ),
                )
              }
            >
              {t`Download vault`}
            </Button>
          </SettingsRow>
        </SettingsSection>
        <ConfirmDialog
          open={cleaning()}
          onOpenChange={setCleaning}
          title={t`Remove orphaned files?`}
          description={t`Files nothing links to are deleted for good. Files in use are not touched.`}
          confirmLabel={t`Remove files`}
          danger
          onConfirm={async () => {
            await applyChange(
              async () => {
                const result = await callApi((api) => api.admin.runOrphanCleanup())
                await queryClient.invalidateQueries({ queryKey: keys.adminStorage })
                return result
              },
              t`Orphaned files removed`,
            )
            setCleaning(false)
          }}
        />
      </SettingsScreen>
    </Allowed>
  )
}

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
    <Allowed when={settingsRight(session.data ?? undefined)} title={t`Maintenance`}>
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
