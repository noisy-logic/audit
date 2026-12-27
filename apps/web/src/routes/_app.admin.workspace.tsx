import { t as tMacro } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import type { FormEvent } from "react"
import type { Locale, WorkspaceSettings } from "@audit/domain/identity/schema"
import { Label } from "@audit/ui/label.tsx"
import { Select } from "@audit/ui/select.tsx"
import { Switch } from "@audit/ui/switch.tsx"
import { ErrorMessage, LoadingRows, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { fieldWidth, TextField } from "../components/form.tsx"
import { SaveActions, SaveStatus, useDraft } from "../components/settings/parts.tsx"
import { callApi } from "@audit/web-core/api"
import { keys, workspaceQuery } from "@audit/web-core/queries"
import { FIELD_LIMITS } from "@audit/web-core/forms"

export const Route = createFileRoute("/_app/admin/workspace")({
  staticData: { crumb: () => ({ label: tMacro`Workspace` }) },
  component: WorkspacePage,
})

const LOCALE_NAMES: Record<Locale, string> = {
  en: "English",
  "pt-BR": "Português (Brasil)",
  es: "Español",
}

interface Workspace {
  readonly name: string
  readonly settings: WorkspaceSettings
}

function WorkspacePage() {
  const { t } = useLingui()
  const workspace = useQuery(workspaceQuery)

  return (
    <>
      <PageHeader
        title={t`Workspace settings`}
        description={t`Defaults and policies for everyone in the workspace.`}
      />
      {workspace.isPending ? (
        <LoadingRows rows={6} />
      ) : workspace.isError ? (
        <ErrorMessage error={workspace.error} onRetry={() => void workspace.refetch()} />
      ) : (
        <div className="space-y-6">
          <GeneralCard workspace={workspace.data} />
          <SessionsCard workspace={workspace.data} />
          <MembersCard workspace={workspace.data} />
          <EditorCard sourceMode={workspace.data.settings.editor?.sourceMode === true} />
        </div>
      )}
    </>
  )
}

/** Saves a part of the settings; the rest is sent as the server has it, so nothing reverts. */
function useSaveSettings(workspace: Workspace) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      readonly name?: string
      readonly settings: Partial<WorkspaceSettings>
    }) =>
      callApi((api) =>
        api.workspace.update({
          payload: {
            ...(input.name === undefined ? {} : { name: input.name }),
            settings: { ...workspace.settings, ...input.settings },
          },
        }),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: keys.workspace })
      await queryClient.invalidateQueries({ queryKey: keys.session })
    },
  })
}

function GeneralCard({ workspace }: { readonly workspace: Workspace }) {
  const { t } = useLingui()
  const draft = useDraft({ name: workspace.name, defaultLocale: workspace.settings.defaultLocale })
  const save = useSaveSettings(workspace)
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const sent = { ...draft.value, name: draft.value.name.trim() }
    save.mutate(
      { name: sent.name, settings: { defaultLocale: sent.defaultLocale } },
      { onSuccess: () => draft.saved(sent) },
    )
  }
  return (
    <SettingsCard
      title={t`General`}
      description={
        <Trans>
          The name people see and the language new members start with. Accent colour, logo and theme
          are under{" "}
          <Link to="/admin/branding" className="text-link underline">
            branding
          </Link>
          .
        </Trans>
      }
      onSubmit={onSubmit}
      footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
      footer={<SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />}
    >
      <TextField
        name="name"
        width="md"
        label={t`Workspace name`}
        value={draft.value.name}
        onChange={(event) => draft.set({ name: event.currentTarget.value })}
        required
        maxLength={FIELD_LIMITS.workspaceName}
      />
      <div className="space-y-2">
        <Label htmlFor="defaultLocale">
          <Trans>Default language</Trans>
        </Label>
        <Select
          value={draft.value.defaultLocale}
          onValueChange={(value) => draft.set({ defaultLocale: value as Locale })}
          id="defaultLocale"
          className={fieldWidth.sm}
          options={(Object.keys(LOCALE_NAMES) as Locale[]).map((code) => ({
            value: code,
            label: LOCALE_NAMES[code],
          }))}
        />
      </div>
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}

function SessionsCard({ workspace }: { readonly workspace: Workspace }) {
  const { t } = useLingui()
  const { settings } = workspace
  const draft = useDraft({
    twoFactorPolicy: settings.twoFactorPolicy,
    sessionDays: String(settings.sessionDays),
    idleDays: String(settings.idleDays),
  })
  const save = useSaveSettings(workspace)
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const sent = draft.value
    save.mutate(
      {
        settings: {
          twoFactorPolicy: sent.twoFactorPolicy,
          sessionDays: Number(sent.sessionDays),
          idleDays: Number(sent.idleDays),
        },
      },
      { onSuccess: () => draft.saved(sent) },
    )
  }
  return (
    <SettingsCard
      title={t`Sign-in and sessions`}
      description={t`How long people stay signed in, and who must use two-factor authentication. Changes apply to new sessions.`}
      onSubmit={onSubmit}
      footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
      footer={<SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />}
    >
      <div className="space-y-2">
        <Label htmlFor="twoFactorPolicy">
          <Trans>Two-factor policy</Trans>
        </Label>
        <Select
          value={draft.value.twoFactorPolicy}
          onValueChange={(value) =>
            draft.set({ twoFactorPolicy: value as WorkspaceSettings["twoFactorPolicy"] })
          }
          id="twoFactorPolicy"
          className={fieldWidth.sm}
          options={[
            { value: "off", label: t`Optional` },
            { value: "admins", label: t`Required for admins` },
            { value: "everyone", label: t`Required for everyone` },
          ]}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          name="sessionDays"
          type="number"
          width="xs"
          label={t`Session length (days)`}
          value={draft.value.sessionDays}
          onChange={(event) => draft.set({ sessionDays: event.currentTarget.value })}
          required
          min={1}
          max={365}
        />
        <TextField
          name="idleDays"
          type="number"
          width="xs"
          label={t`Idle timeout (days)`}
          value={draft.value.idleDays}
          onChange={(event) => draft.set({ idleDays: event.currentTarget.value })}
          required
          min={1}
          max={90}
        />
      </div>
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}

function MembersCard({ workspace }: { readonly workspace: Workspace }) {
  const { t } = useLingui()
  const draft = useDraft({ membersCanInvite: workspace.settings.membersCanInvite })
  const save = useSaveSettings(workspace)
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const sent = draft.value
    save.mutate({ settings: sent }, { onSuccess: () => draft.saved(sent) })
  }
  return (
    <SettingsCard
      title={t`Invitations`}
      description={
        <Trans>
          Who may invite people. How long audit records are kept is under{" "}
          <Link to="/admin/retention" className="text-link underline">
            retention
          </Link>
          .
        </Trans>
      }
      onSubmit={onSubmit}
      footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
      footer={<SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor="membersCanInvite">
            <Trans>Members can invite others</Trans>
          </Label>
          <p id="membersCanInviteHelp" className="text-fg-muted">
            <Trans>When off, only owners and admins create invites.</Trans>
          </p>
        </div>
        <Switch
          id="membersCanInvite"
          aria-describedby="membersCanInviteHelp"
          checked={draft.value.membersCanInvite}
          onCheckedChange={(checked) => draft.set({ membersCanInvite: checked })}
        />
      </div>
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}

function EditorCard({ sourceMode }: { readonly sourceMode: boolean }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const draft = useDraft({ sourceMode })

  const save = useMutation({
    mutationFn: (payload: { readonly sourceMode: boolean }) =>
      callApi((api) => api.admin.updateEditor({ payload })),
    onSuccess: async (_, sent) => {
      draft.saved(sent)
      await queryClient.invalidateQueries({ queryKey: keys.workspace })
      await queryClient.invalidateQueries({ queryKey: keys.session })
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    save.mutate(draft.value)
  }

  return (
    <SettingsCard
      title={t`Editor`}
      description={t`Editing features people in the workspace can turn on for themselves.`}
      onSubmit={onSubmit}
      footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
      footer={<SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor="editorSourceMode">
            <Trans>Source mode</Trans>
          </Label>
          <p className="text-fg-muted" id="editorSourceModeHelp">
            <Trans>Lets people who opt in edit docs as Markdown.</Trans>
          </p>
        </div>
        <Switch
          id="editorSourceMode"
          aria-describedby="editorSourceModeHelp"
          checked={draft.value.sourceMode}
          onCheckedChange={(checked) => draft.set({ sourceMode: checked })}
        />
      </div>
      {save.error !== null && <ErrorMessage error={save.error} />}
    </SettingsCard>
  )
}
