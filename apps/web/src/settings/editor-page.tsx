import { isWorkspaceAdmin } from "@audit/domain/roles"
import { Switch } from "@audit/kit/choice"
import { link } from "@audit/kit/recipes.ts"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { callApi } from "@audit/web-core/api"
import { keys, sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { Show } from "solid-js"
import { applyChange, SettingsScreen } from "./frame.tsx"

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
            title={t`Markdown`}
            description={
              me().workspace.editorSourceMode ? (
                t`Edit docs as Markdown text instead of formatted text.`
              ) : isWorkspaceAdmin(me().role) ? (
                <>
                  {t`Source mode is off for this workspace.`}{" "}
                  <a href="/admin/workspace" class={link}>
                    {t`Turn it on in Admin › Workspace`}
                  </a>
                </>
              ) : (
                t`Source mode is off for this workspace. Ask an admin to turn it on.`
              )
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
