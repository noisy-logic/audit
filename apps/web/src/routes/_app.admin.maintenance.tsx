import { t as tMacro } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { Button } from "@audit/ui/button.tsx"
import { Spinner } from "@audit/ui/spinner.tsx"
import { Download } from "lucide-react"
import type { ReactNode } from "react"
import { ErrorMessage, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { callApi } from "@audit/web-core/api"
import { responseError } from "@audit/web-core/upload"
import { keys } from "@audit/web-core/queries"

export const Route = createFileRoute("/_app/admin/maintenance")({
  staticData: { crumb: () => ({ label: tMacro`Maintenance` }) },
  component: MaintenancePage,
})

/** A queued job's note, with a spinner so the wait is visible. */
function Queued({ children }: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <Spinner />
      {children}
    </span>
  )
}

function MaintenancePage() {
  const { t } = useLingui()
  const queryClient = useQueryClient()

  const reindexStatus = useQuery({
    queryKey: ["search", "reindex"],
    queryFn: () => callApi((api) => api.search.reindexStatus()),
    refetchInterval: (query) => (query.state.data?.state === "queued" ? 1500 : false),
  })
  const queued = reindexStatus.data?.state === "queued"

  const reindex = useMutation({
    mutationFn: () => callApi((api) => api.search.reindex()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["search"] })
    },
  })

  const maintenance = useQuery({
    queryKey: keys.adminMaintenance,
    queryFn: () => callApi((api) => api.admin.maintenance()),
    refetchInterval: (query) =>
      query.state.data?.rebalance.state === "queued" ||
      query.state.data?.compaction.state === "queued"
        ? 1500
        : false,
  })
  const rebalanceQueued = maintenance.data?.rebalance.state === "queued"
  const compactionQueued = maintenance.data?.compaction.state === "queued"

  const rebalance = useMutation({
    mutationFn: () => callApi((api) => api.admin.rebalanceBoards()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.adminMaintenance })
    },
  })

  const compaction = useMutation({
    mutationFn: () => callApi((api) => api.admin.compactDocs()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.adminMaintenance })
    },
  })

  // POST keeps the export out of cross-site navigations; the blob is saved from an object URL.
  const exportData = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/admin/export", {
        method: "POST",
        credentials: "same-origin",
      })
      if (!response.ok) throw await responseError(response)
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement("a")
      link.href = url
      link.download = "workspace-export.jsonl"
      link.click()
      URL.revokeObjectURL(url)
      void queryClient.invalidateQueries({ queryKey: keys.adminOverview })
    },
  })

  return (
    <>
      <PageHeader
        title={t`Maintenance`}
        description={t`Rebuild the search index, rebalance boards, compact docs and export workspace data.`}
      />
      <div className="space-y-6">
        <SettingsCard
          title={t`Search index`}
          description={t`Rebuild the index from current data.`}
          footerNote={
            queued ? (
              <Queued>
                <Trans>Rebuild queued. This page updates when it finishes.</Trans>
              </Queued>
            ) : reindexStatus.data?.state === "done" ? (
              <Trans>Search index rebuilt for {reindexStatus.data.updated ?? 0} items.</Trans>
            ) : undefined
          }
          footer={
            <Button
              variant="outline"
              onClick={() => reindex.mutate()}
              disabled={reindex.isPending || queued}
            >
              <Trans>Rebuild search index</Trans>
            </Button>
          }
        >
          {reindex.error !== null ? (
            <ErrorMessage error={reindex.error} />
          ) : (
            <p className="text-fg-muted">
              <Trans>Search may be slow while it runs.</Trans>
            </p>
          )}
        </SettingsCard>

        <SettingsCard
          title={t`Board positions`}
          description={t`Rewrite the position keys on every board.`}
          footerNote={
            rebalanceQueued ? (
              <Queued>
                <Trans>Rebalance queued. This page updates when it finishes.</Trans>
              </Queued>
            ) : maintenance.data?.rebalance.state === "done" ? (
              <Trans>Rebalanced {maintenance.data.rebalance.count ?? 0} boards.</Trans>
            ) : undefined
          }
          footer={
            <Button
              variant="outline"
              onClick={() => rebalance.mutate()}
              disabled={rebalance.isPending || rebalanceQueued}
            >
              <Trans>Rebalance all boards</Trans>
            </Button>
          }
        >
          {rebalance.error !== null ? (
            <ErrorMessage error={rebalance.error} />
          ) : (
            <p className="text-fg-muted">
              <Trans>
                Column and task keys become short and evenly spaced. Task order does not change.
              </Trans>
            </p>
          )}
        </SettingsCard>

        <SettingsCard
          title={t`Doc compaction`}
          description={t`Rebuild large docs from their content to drop accumulated edit history.`}
          footerNote={
            compactionQueued ? (
              <Queued>
                <Trans>Compaction queued. This page updates when it finishes.</Trans>
              </Queued>
            ) : maintenance.data?.compaction.state === "done" ? (
              <Trans>Compacted {maintenance.data.compaction.count ?? 0} docs.</Trans>
            ) : undefined
          }
          footer={
            <Button
              variant="outline"
              onClick={() => compaction.mutate()}
              disabled={compaction.isPending || compactionQueued}
            >
              <Trans>Compact docs</Trans>
            </Button>
          }
        >
          {compaction.error !== null ? (
            <ErrorMessage error={compaction.error} />
          ) : (
            <p className="text-fg-muted">
              <Trans>
                The previous state is kept as a version. Docs open right now are skipped.
              </Trans>
            </p>
          )}
        </SettingsCard>

        <SettingsCard
          title={t`Export`}
          description={t`Download every workspace record as JSON Lines.`}
          footerNote={exportData.isPending ? t`Preparing the file…` : undefined}
          footer={
            <Button
              variant="outline"
              onClick={() => exportData.mutate()}
              disabled={exportData.isPending}
            >
              <Download aria-hidden="true" />
              <Trans>Download export</Trans>
            </Button>
          }
        >
          {exportData.error !== null ? (
            <ErrorMessage error={exportData.error} />
          ) : (
            <p className="text-fg-muted">
              <Trans>One record per line. The file can be large.</Trans>
            </p>
          )}
        </SettingsCard>
      </div>
    </>
  )
}
