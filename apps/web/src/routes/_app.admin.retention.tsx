import { t as tMacro } from "@lingui/core/macro"
import { useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import type { FormEvent } from "react"
import type { WorkspaceSettings } from "@audit/domain/identity/schema"
import { TextField } from "../components/form.tsx"
import { ErrorMessage, LoadingRows, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { SaveActions, SaveStatus, useDraft } from "../components/settings/parts.tsx"
import { callApi } from "@audit/web-core/api"
import { keys, workspaceQuery } from "@audit/web-core/queries"

export const Route = createFileRoute("/_app/admin/retention")({
  staticData: { crumb: () => ({ label: tMacro`Retention` }) },
  component: RetentionPage,
})

function RetentionPage() {
  const { t } = useLingui()
  const workspace = useQuery(workspaceQuery)

  return (
    <>
      <PageHeader
        title={t`Retention`}
        description={t`How long audit records, deleted files and messages are kept.`}
      />
      {workspace.isPending ? (
        <LoadingRows rows={4} />
      ) : workspace.isError ? (
        <ErrorMessage error={workspace.error} onRetry={() => void workspace.refetch()} />
      ) : (
        <RetentionForm settings={workspace.data.settings} />
      )}
    </>
  )
}

interface Periods {
  readonly trailDays: string
  readonly softDeleteDays: string
  readonly messageDays: string
}

function RetentionForm({ settings }: { readonly settings: WorkspaceSettings }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const draft = useDraft<Periods>({
    trailDays: String(settings.trailRetentionDays),
    softDeleteDays: String(settings.softDeleteRetentionDays ?? ""),
    messageDays:
      settings.messageRetentionDays === null ? "" : String(settings.messageRetentionDays),
  })

  const save = useMutation({
    mutationFn: async (input: Periods) => {
      const trailRetentionDays = Number(input.trailDays)
      const softDeleteRetentionDays = Number(input.softDeleteDays)
      await callApi((api) =>
        api.admin.updateRetention({
          payload: { trailRetentionDays, softDeleteRetentionDays },
        }),
      )
      // Message retention is a workspace setting; send the full settings object with
      // every retention value set from this form so nothing reverts.
      await callApi((api) =>
        api.workspace.update({
          payload: {
            settings: {
              ...settings,
              trailRetentionDays,
              softDeleteRetentionDays,
              messageRetentionDays:
                input.messageDays.trim() === "" ? null : Number(input.messageDays),
            },
          },
        }),
      )
    },
    onSuccess: async (_, sent) => {
      draft.saved(sent)
      await queryClient.invalidateQueries({ queryKey: keys.workspace })
      await queryClient.invalidateQueries({ queryKey: keys.adminStorage })
      await queryClient.invalidateQueries({ queryKey: keys.adminOverview })
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    save.mutate(draft.value)
  }

  return (
    <SettingsCard
      title={t`Retention periods`}
      description={t`Older records are removed by a daily job. Shortening a period removes records at the next run.`}
      onSubmit={onSubmit}
      footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
      footer={<SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />}
    >
      <TextField
        name="trailDays"
        type="number"
        width="xs"
        min={30}
        max={3650}
        required
        label={t`Audit log retention (days)`}
        hint={t`From 30 to 3650 days.`}
        value={draft.value.trailDays}
        onChange={(event) => draft.set({ trailDays: event.currentTarget.value })}
      />
      <TextField
        name="softDeleteDays"
        type="number"
        width="xs"
        min={1}
        max={3650}
        required
        label={t`Deleted file retention (days)`}
        hint={t`How long deleted files are kept before they are purged.`}
        value={draft.value.softDeleteDays}
        onChange={(event) => draft.set({ softDeleteDays: event.currentTarget.value })}
      />
      <TextField
        name="messageDays"
        type="number"
        width="xs"
        min={1}
        max={3650}
        label={t`Message retention (days)`}
        hint={t`Leave empty to keep messages indefinitely.`}
        value={draft.value.messageDays}
        onChange={(event) => draft.set({ messageDays: event.currentTarget.value })}
      />
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}
