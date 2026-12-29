import type { Locale, Workspace, WorkspaceSettings } from "@audit/domain/identity/schema"
import { Button } from "@audit/kit/button"
import { Switch } from "@audit/kit/choice"
import { Select } from "@audit/kit/select"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { holds } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { keys, sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { createSignal, Show } from "solid-js"
import { Allowed, applyChange, LoadFailed, SettingsScreen, usePending } from "../settings/frame.tsx"
import { useWorkspace, DaysRow } from "./workspace-shared.tsx"

const LANGUAGES: ReadonlyArray<{ value: Locale; label: string }> = [
  { value: "en", label: "English" },
  { value: "es", label: "Español" },
  { value: "pt-BR", label: "Português (Brasil)" },
]

/** Workspace: who may invite, defaults for new people, sessions, search language and the editor. */
export const AdminWorkspacePage = () => {
  const session = useQuery(() => sessionQuery)
  const { workspace, save } = useWorkspace()
  const queryClient = useQueryClient()
  const [days, setDays] = createSignal<{ sessionDays?: number; idleDays?: number }>({})
  const [pending, run] = usePending()
  const setting = <K extends keyof WorkspaceSettings>(key: K, value: WorkspaceSettings[K]) =>
    void save((current) => ({ settings: { ...current.settings, [key]: value } }))

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Workspace`}>
      <SettingsScreen
        title={t`Workspace`}
        description={t`Changing these affects new sessions and the look of the app for everyone.`}
      >
        <Show
          when={!workspace.isError}
          fallback={<LoadFailed onRetry={() => void workspace.refetch()} />}
        >
          <Show when={workspace.data} fallback={<Skeleton class="h-64 w-full rounded-lg" />}>
            {(data) => (
              <>
                <SettingsSection
                  title={t`People`}
                  description={t`Who may bring others in and what they must use to sign in.`}
                >
                  <SettingsRow
                    label={t`Members can invite others`}
                    description={t`As members or guests; only admins invite admins.`}
                  >
                    <Switch
                      label={t`Members can invite others`}
                      hideLabel
                      checked={data().settings.membersCanInvite}
                      onChange={(on) => setting("membersCanInvite", on)}
                    />
                  </SettingsRow>
                  <SettingsRow
                    label={t`Two-factor policy`}
                    description={t`People it applies to set it up the next time they sign in.`}
                  >
                    <Select
                      label={t`Two-factor policy`}
                      hideLabel
                      class="sm:w-60"
                      value={data().settings.twoFactorPolicy}
                      options={[
                        { value: "off", label: t`Optional for everyone` },
                        { value: "admins", label: t`Required for owners and admins` },
                        { value: "everyone", label: t`Required for everyone` },
                      ]}
                      onChange={(value) =>
                        setting("twoFactorPolicy", value as WorkspaceSettings["twoFactorPolicy"])
                      }
                    />
                  </SettingsRow>
                </SettingsSection>

                <SettingsSection
                  title={t`Defaults`}
                  description={t`What people see until they choose for themselves.`}
                >
                  <SettingsRow label={t`Default language`}>
                    <Select
                      label={t`Default language`}
                      hideLabel
                      class="sm:w-60"
                      value={data().settings.defaultLocale}
                      options={LANGUAGES}
                      onChange={(value) => setting("defaultLocale", value as Locale)}
                    />
                  </SettingsRow>
                  <SettingsRow
                    label={t`Search language`}
                    description={t`How words are matched in search: plural forms, accents.`}
                  >
                    <Select
                      label={t`Search language`}
                      hideLabel
                      class="sm:w-60"
                      value={data().searchConfig}
                      options={[
                        { value: "english", label: "English" },
                        { value: "spanish", label: "Español" },
                        { value: "portuguese", label: "Português" },
                      ]}
                      onChange={(value) =>
                        void save(() => ({ searchConfig: value as Workspace["searchConfig"] }))
                      }
                    />
                  </SettingsRow>
                </SettingsSection>

                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    void run(async () => {
                      if (
                        await save((current) => ({
                          settings: { ...current.settings, ...days() },
                        }))
                      )
                        setDays({})
                    })
                  }}
                >
                  <SettingsSection
                    title={t`Sessions`}
                    description={t`How long people stay signed in. Applies to new sessions.`}
                    footer={
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={Object.keys(days()).length === 0}
                        loading={pending()}
                      >
                        {t`Save`}
                      </Button>
                    }
                  >
                    <DaysRow
                      label={t`Session length in days`}
                      value={days().sessionDays ?? data().settings.sessionDays}
                      min={1}
                      max={365}
                      onInput={(value) =>
                        value !== null && setDays((current) => ({ ...current, sessionDays: value }))
                      }
                    />
                    <DaysRow
                      label={t`Idle timeout in days`}
                      description={t`A session unused this long ends.`}
                      value={days().idleDays ?? data().settings.idleDays}
                      min={1}
                      max={90}
                      onInput={(value) =>
                        value !== null && setDays((current) => ({ ...current, idleDays: value }))
                      }
                    />
                  </SettingsSection>
                </form>

                <SettingsSection
                  title={t`Editor`}
                  description={t`Editing features people in the workspace can turn on for themselves.`}
                >
                  <SettingsRow
                    label={t`Source mode`}
                    description={t`Lets people who opt in edit docs as Markdown.`}
                  >
                    <Switch
                      label={t`Source mode`}
                      hideLabel
                      checked={data().settings.editor?.sourceMode ?? false}
                      onChange={(on) =>
                        void applyChange(
                          () =>
                            callApi((api) =>
                              api.admin.updateEditor({ payload: { sourceMode: on } }),
                            ).then(() =>
                              Promise.all([
                                queryClient.invalidateQueries({ queryKey: keys.workspace }),
                                queryClient.invalidateQueries({ queryKey: keys.session }),
                              ]),
                            ),
                          on ? t`Source mode allowed` : t`Source mode turned off`,
                        )
                      }
                    />
                  </SettingsRow>
                </SettingsSection>
              </>
            )}
          </Show>
        </Show>
      </SettingsScreen>
    </Allowed>
  )
}
