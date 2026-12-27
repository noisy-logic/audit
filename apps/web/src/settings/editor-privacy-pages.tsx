import { Button } from "@audit/kit/button"
import { Switch } from "@audit/kit/choice"
import { DataTable } from "@audit/kit/table"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { delegationsQuery } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { formatDateTime } from "@audit/web-core/format"
import { keys, sessionQuery } from "@audit/web-core/queries"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import Download from "lucide-solid/icons/download"
import { Show } from "solid-js"
import { applyChange, SettingsScreen, usePending } from "./frame.tsx"

/** Editor: how the person edits docs. Source mode needs the workspace to allow it first. */
export const EditorPage = () => {
  const queryClient = useQueryClient()
  const session = useQuery(() => sessionQuery)
  const set = (next: { sourceMode: boolean; vimKeys: boolean }) =>
    void applyChange(
      () =>
        callApi((api) => api.me.updateEditor({ payload: next })).then(() =>
          queryClient.invalidateQueries({ queryKey: keys.session }),
        ),
      t`Editor settings saved`,
    )

  return (
    <SettingsScreen title={t`Editor`} description={t`How you edit docs.`}>
      <Show when={session.data}>
        {(me) => (
          <SettingsSection
            title={t`Source mode`}
            description={
              me().workspace.editorSourceMode
                ? t`Edit docs as Markdown text instead of formatted text.`
                : t`Source mode is off for this workspace. An admin must turn it on first.`
            }
          >
            <SettingsRow
              label={t`Source mode`}
              description={t`Docs open as Markdown, with the formatting marks shown.`}
            >
              <Switch
                label={t`Source mode`}
                hideLabel
                checked={me().editor.sourceMode}
                disabled={!me().workspace.editorSourceMode}
                onChange={(on) => set({ sourceMode: on, vimKeys: me().editor.vimKeys })}
              />
            </SettingsRow>
            <SettingsRow
              label={t`Vim keys in source mode`}
              description={t`Normal, insert and visual modes, as in Vim.`}
            >
              <Switch
                label={t`Vim keys in source mode`}
                hideLabel
                checked={me().editor.vimKeys}
                disabled={!me().workspace.editorSourceMode || !me().editor.sourceMode}
                onChange={(on) => set({ sourceMode: me().editor.sourceMode, vimKeys: on })}
              />
            </SettingsRow>
          </SettingsSection>
        )}
      </Show>
    </SettingsScreen>
  )
}

/** Privacy: the person's data to take away, and what components may do on their behalf. */
export const PrivacyPage = () => {
  const queryClient = useQueryClient()
  const delegations = useQuery(() => delegationsQuery)
  const [pending, run] = usePending()

  const download = () =>
    run(async () => {
      try {
        const data = await callApi((api) => api.people.exportMine())
        const url = URL.createObjectURL(
          new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
        )
        const link = document.createElement("a")
        link.href = url
        link.download = "audit-personal-data.json"
        link.click()
        URL.revokeObjectURL(url)
      } catch {
        toast({ title: t`Could not prepare your data. Try again.`, tone: "error" })
      }
    })

  const active = () => (delegations.data ?? []).filter((entry) => entry.revokedAt === null)

  return (
    <SettingsScreen title={t`Privacy`} description={t`Your personal data in this workspace.`}>
      <SettingsSection
        title={t`Download your data`}
        description={t`Your profile, tasks, comments, messages and docs you wrote, as one JSON file.`}
      >
        <SettingsRow label={t`Personal data`} description={t`Only what you can see is included.`}>
          <Button icon={Download} loading={pending()} onClick={() => void download()}>
            {t`Download JSON`}
          </Button>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection
        title={t`Acting for you`}
        description={t`Components you allowed to act in your name. Revoking stops them at once.`}
      >
        <DataTable
          label={t`Components acting for you`}
          rows={delegations.isPending ? undefined : active()}
          rowId={(entry) => entry.id}
          rowLabel={(entry) => entry.componentId}
          empty={<p class="px-4 py-3 text-sm text-fg-subtle">{t`No component acts for you.`}</p>}
          columns={[
            { id: "component", header: t`Component`, cell: (entry) => entry.componentId },
            { id: "purpose", header: t`Purpose`, cell: (entry) => entry.purpose },
            {
              id: "since",
              header: t`Since`,
              phone: "labelled",
              cell: (entry) => formatDateTime(entry.createdAt),
            },
          ]}
          rowMenu={(entry) => [
            {
              label: t`Revoke`,
              danger: true,
              onSelect: () =>
                void applyChange(
                  () =>
                    callApi((api) =>
                      api.components.revokeDelegation({ params: { delegationId: entry.id } }),
                    ).then(() =>
                      queryClient.invalidateQueries({ queryKey: delegationsQuery.queryKey }),
                    ),
                  t`Revoked`,
                ),
            },
          ]}
        />
      </SettingsSection>
    </SettingsScreen>
  )
}
