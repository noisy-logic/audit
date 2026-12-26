import { t as tMacro } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import type { FormEvent } from "react"
import type { EditorPrefsInput } from "@audit/domain/identity/schema"
import { Label } from "@audit/ui/label.tsx"
import { Switch } from "@audit/ui/switch.tsx"
import { ErrorMessage, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { SaveActions, SaveStatus, useDraft } from "../components/settings/parts.tsx"
import { useMe } from "../components/use-me.ts"
import { callApi } from "@audit/web-core/api"
import { keys } from "@audit/web-core/queries"

export const Route = createFileRoute("/_app/settings/editor")({
  staticData: { crumb: () => ({ label: tMacro`Editor` }) },
  component: EditorSettingsPage,
})

function EditorSettingsPage() {
  const { t } = useLingui()
  const me = useMe()
  const queryClient = useQueryClient()
  const draft = useDraft<EditorPrefsInput>(me.editor)
  const allowed = me.workspace.editorSourceMode

  const save = useMutation({
    mutationFn: (payload: EditorPrefsInput) => callApi((api) => api.me.updateEditor({ payload })),
    onSuccess: async (_, sent) => {
      draft.saved(sent)
      await queryClient.invalidateQueries({ queryKey: keys.session })
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    save.mutate(draft.value)
  }

  return (
    <>
      <PageHeader title={t`Editor`} description={t`How you edit docs.`} />
      <SettingsCard
        title={t`Source mode`}
        description={t`Edit a doc as Markdown text from its tab. Available when your workspace allows source mode.`}
        onSubmit={onSubmit}
        footerNote={<SaveStatus dirty={draft.dirty} saved={save.isSuccess} failed={save.isError} />}
        footer={
          <SaveActions dirty={draft.dirty} pending={save.isPending} onDiscard={draft.reset} />
        }
      >
        {!allowed && (
          <p className="rounded-md bg-recessed p-3 text-fg-muted" id="source-mode-off">
            <Trans>Source mode is off for this workspace. An admin must turn it on first.</Trans>
          </p>
        )}
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="editorSourceMode">
              <Trans>Source mode</Trans>
            </Label>
            <p id="editorSourceModeHelp" className="text-fg-muted">
              <Trans>Adds a Markdown tab to every doc.</Trans>
            </p>
          </div>
          <Switch
            id="editorSourceMode"
            aria-describedby={
              allowed ? "editorSourceModeHelp" : "editorSourceModeHelp source-mode-off"
            }
            checked={draft.value.sourceMode}
            disabled={save.isPending}
            onCheckedChange={(checked) => draft.set({ sourceMode: checked })}
          />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="editorVimKeys">
              <Trans>Vim keys in source mode</Trans>
            </Label>
            <p id="editorVimKeysHelp" className="text-fg-muted">
              <Trans>Vim keybindings in the Markdown tab.</Trans>
            </p>
          </div>
          <Switch
            id="editorVimKeys"
            aria-describedby="editorVimKeysHelp"
            checked={draft.value.vimKeys}
            disabled={save.isPending || !draft.value.sourceMode}
            onCheckedChange={(checked) => draft.set({ vimKeys: checked })}
          />
        </div>
        {save.error !== null && <ErrorMessage error={save.error} />}
      </SettingsCard>
    </>
  )
}
