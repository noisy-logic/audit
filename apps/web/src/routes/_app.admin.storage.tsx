import { t as tMacro } from "@lingui/core/macro"
import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { useState } from "react"
import { Button } from "@audit/ui/button.tsx"
import { Trash2 } from "lucide-react"
import { ConfirmDialog } from "../components/actions/confirm-dialog.tsx"
import { ErrorMessage, LoadingRows, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { SummaryRow } from "../components/settings/parts.tsx"
import { callApi } from "@audit/web-core/api"
import { formatBytes } from "@audit/web-core/format"
import { adminStorageQuery, keys } from "@audit/web-core/queries"

export const Route = createFileRoute("/_app/admin/storage")({
  staticData: { crumb: () => ({ label: tMacro`Storage` }) },
  component: StoragePage,
})

function StoragePage() {
  const { t, i18n } = useLingui()
  const queryClient = useQueryClient()
  const storage = useQuery(adminStorageQuery)
  const [confirming, setConfirming] = useState(false)

  const cleanup = useMutation({
    mutationFn: () => callApi((api) => api.admin.runOrphanCleanup()),
    onSuccess: async () => {
      setConfirming(false)
      await queryClient.invalidateQueries({ queryKey: keys.adminStorage })
      await queryClient.invalidateQueries({ queryKey: keys.adminOverview })
    },
  })

  const header = (
    <PageHeader
      title={t`Storage`}
      description={t`Space used by uploaded files across the workspace.`}
    />
  )
  if (storage.isPending) {
    return (
      <>
        {header}
        <LoadingRows rows={5} />
      </>
    )
  }
  if (storage.isError) {
    return (
      <>
        {header}
        <ErrorMessage error={storage.error} onRetry={() => void storage.refetch()} />
      </>
    )
  }

  const data = storage.data
  const percent = data.quotaBytes > 0 ? Math.min(100, (data.usedBytes / data.quotaBytes) * 100) : 0
  const used = formatBytes(i18n.locale, data.usedBytes)
  const quota = formatBytes(i18n.locale, data.quotaBytes)

  return (
    <>
      {header}
      <div className="space-y-6">
        <SettingsCard title={t`Usage`} description={t`${used} of ${quota} used`}>
          <div className="space-y-2">
            <progress
              aria-label={t`Storage used`}
              max={100}
              value={Math.round(percent)}
              className="block h-2 w-full overflow-hidden rounded-full bg-recessed accent-accent [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-recessed [&::-webkit-progress-value]:bg-accent"
            />
            <p className="text-sm text-fg-muted">{t`${Math.round(percent)}% of the quota`}</p>
          </div>
          <dl className="divide-y divide-hairline">
            <SummaryRow label={t`Upload limit per file`}>
              {formatBytes(i18n.locale, data.uploadLimitBytes)}
            </SummaryRow>
            <SummaryRow label={t`Soft-deleted files`}>{data.softDeletedFiles}</SummaryRow>
          </dl>
          {data.usedBytes === 0 && (
            <p className="text-fg-muted">
              <Trans>
                No files uploaded yet. Files attached to tasks, docs and messages count here.
              </Trans>
            </p>
          )}
          <p className="text-sm text-fg-muted">
            <Trans>
              Soft-deleted files are kept until their{" "}
              <Link to="/admin/retention" className="text-link underline">
                retention period
              </Link>{" "}
              ends.
            </Trans>
          </p>
        </SettingsCard>

        <SettingsCard
          tone="danger"
          title={t`Orphaned files`}
          description={t`Files that no item links to any more. Those unlinked for more than 7 days can be removed now instead of waiting for the daily cleanup.`}
          footerNote={
            cleanup.isSuccess ? (
              <Plural
                value={cleanup.data?.purged ?? 0}
                one="Removed # file."
                other="Removed # files."
              />
            ) : data.orphanedFiles === 0 ? (
              t`Nothing to clean up.`
            ) : undefined
          }
          footer={
            <Button
              variant="destructive"
              onClick={() => setConfirming(true)}
              disabled={cleanup.isPending || data.orphanedFiles === 0}
            >
              <Trash2 aria-hidden="true" />
              <Trans>Remove orphaned files</Trans>
            </Button>
          }
        >
          <p className="text-2xl font-semibold text-fg-strong tabular-nums">
            {data.orphanedFiles}
            <span className="ms-2 text-base font-normal text-fg-muted">
              <Trans>files waiting</Trans>
            </span>
          </p>
          {cleanup.error !== null && <ErrorMessage error={cleanup.error} />}
        </SettingsCard>
      </div>
      <ConfirmDialog
        open={confirming}
        title={t`Remove orphaned files?`}
        description={t`Files unlinked for more than 7 days are deleted for good, with their previews. Nothing links to them, so no task, doc or message changes. Newer ones wait until they are 7 days old.`}
        confirmLabel={t`Remove files`}
        pending={cleanup.isPending}
        onOpenChange={setConfirming}
        onConfirm={() => cleanup.mutate()}
      />
    </>
  )
}
