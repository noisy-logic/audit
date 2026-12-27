import { Button } from "@audit/kit/button"
import { ConfirmDialog } from "@audit/kit/dialog"
import { MetricGroup, MetricTile } from "@audit/kit/metric"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { downloadPost, holds } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { formatBytes } from "@audit/web-core/format"
import { i18n } from "@audit/web-core/i18n"
import { adminStorageQuery, keys, sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import Download from "lucide-solid/icons/download"
import { createSignal, Show } from "solid-js"
import { Allowed, applyChange, LoadFailed, SettingsScreen, usePending } from "../settings/frame.tsx"

/** Storage: what files take, cleaning up orphans, and taking the workspace's data away. */
export const AdminStoragePage = () => {
  const queryClient = useQueryClient()
  const session = useQuery(() => sessionQuery)
  const storage = useQuery(() => adminStorageQuery)
  const [cleaning, setCleaning] = createSignal(false)
  const [exporting, exportRun] = usePending()
  const [vaulting, vaultRun] = usePending()

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Storage`}>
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
