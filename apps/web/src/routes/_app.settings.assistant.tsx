import { t as tMacro } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import type { AiPreferencesInput } from "@audit/domain/ai/schema"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Switch } from "@audit/ui/switch.tsx"
import { ErrorMessage, LoadingRows, PageHeader, SettingsCard } from "../components/feedback.tsx"
import { callApi } from "@audit/web-core/api"
import { aiKeys, aiPreferencesQuery, aiStatusQuery } from "@audit/web-core/ai"

export const Route = createFileRoute("/_app/settings/assistant")({
  staticData: { crumb: () => ({ label: tMacro`Assistant` }) },
  component: AssistantSettingsPage,
})

/** Low-risk tools a person may let run without reviewing a proposal. */
const AUTO_APPROVE_TOOLS = ["draft_message", "link_entities"] as const

function AssistantSettingsPage() {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const preferences = useQuery(aiPreferencesQuery)
  const status = useQuery(aiStatusQuery)

  const save = useMutation({
    mutationFn: (payload: AiPreferencesInput) =>
      callApi((api) => api.ai.updatePreferences({ payload })),
    onSuccess: (data) => {
      queryClient.setQueryData(aiKeys.preferences, data)
      void queryClient.invalidateQueries({ queryKey: aiKeys.status })
    },
  })

  if (preferences.isPending || status.isPending) {
    return (
      <>
        <PageHeader title={t`Assistant`} />
        <LoadingRows />
      </>
    )
  }
  if (preferences.isError) return <ErrorMessage error={preferences.error} />
  if (status.isError) return <ErrorMessage error={status.error} />

  const workspaceOn = status.data.generativeUiWorkspace
  const generative =
    save.isPending && save.variables.generativeUi !== undefined
      ? save.variables.generativeUi
      : preferences.data.generativeUi
  const autoApprove = preferences.data.autoApproveTools
  const labels: Record<(typeof AUTO_APPROVE_TOOLS)[number], string> = {
    draft_message: t`Send drafted messages without review`,
    link_entities: t`Link items without review`,
  }

  return (
    <>
      <PageHeader title={t`Assistant`} description={t`How the AI assistant answers you.`} />
      <div className="space-y-6">
        <SettingsCard
          title={t`Generated answers`}
          description={
            <Trans>
              Answers can include tables, charts, key figures and buttons that ask a follow-up
              question. Turn this off to get every answer as text; earlier answers are shown as text
              too.
            </Trans>
          }
        >
          {workspaceOn ? null : (
            <p className="text-sm text-fg-muted" id="generative-ui-off">
              <Trans>
                Generated answers are off for this workspace. An admin must turn them on first.
              </Trans>
            </p>
          )}
          <div className="flex items-center justify-between gap-4 rounded-md border border-hairline p-3">
            <Label htmlFor="aiGenerativeUi">
              <Trans>Generated answers</Trans>
            </Label>
            <Switch
              id="aiGenerativeUi"
              aria-describedby={workspaceOn ? undefined : "generative-ui-off"}
              checked={workspaceOn && generative}
              disabled={!workspaceOn || save.isPending}
              onCheckedChange={(checked) => save.mutate({ generativeUi: checked })}
            />
          </div>
        </SettingsCard>

        <SettingsCard
          title={t`Changes without review`}
          description={
            <Trans>
              The assistant proposes every change for your approval. These low-risk ones can run at
              once instead.
            </Trans>
          }
        >
          <fieldset className="space-y-3" disabled={save.isPending}>
            <legend className="sr-only">
              <Trans>Auto-approve these actions</Trans>
            </legend>
            {AUTO_APPROVE_TOOLS.map((tool) => {
              const id = `auto-approve-${tool}`
              return (
                <div key={tool} className="flex items-center gap-2">
                  <Checkbox
                    id={id}
                    checked={autoApprove.includes(tool)}
                    onCheckedChange={(checked) => {
                      const next = autoApprove.filter((name) => name !== tool)
                      save.mutate({ autoApproveTools: checked ? [...next, tool] : next })
                    }}
                  />
                  <Label htmlFor={id}>{labels[tool]}</Label>
                </div>
              )
            })}
          </fieldset>
        </SettingsCard>
        {save.isError ? <ErrorMessage error={save.error} /> : null}
      </div>
    </>
  )
}
