import { Button } from "@audit/kit/button"
import { SettingsSection } from "@audit/kit/settings"
import { Skeleton } from "@audit/kit/skeleton"
import { holds } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { sessionQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { createSignal, Show } from "solid-js"
import { Allowed, applyChange, SettingsScreen, usePending } from "../settings/frame.tsx"
import { useWorkspace, updateWorkspace, DaysRow } from "./workspace-shared.tsx"

/** Retention: how long the audit log, deleted items and messages are kept. */
export const AdminRetentionPage = () => {
  const session = useQuery(() => sessionQuery)
  const { workspace, refresh } = useWorkspace()
  const [typed, setTyped] = createSignal<{
    trail?: number
    deleted?: number
    messages?: number | null
  }>({})
  const [pending, run] = usePending()
  const [trailError, setTrailError] = createSignal<string>()

  const save = (event: SubmitEvent & { currentTarget: HTMLFormElement }) => {
    event.preventDefault()
    const data = workspace.data
    if (data === undefined) return
    const values = typed()
    // The server keeps at least 30 days whatever it is sent: say so instead of saving 30.
    if (values.trail !== undefined && values.trail < 30) {
      setTrailError(t`Keep the audit log at least 30 days.`)
      event.currentTarget.querySelector<HTMLInputElement>("input[aria-invalid='true']")?.focus()
      return
    }
    void run(async () => {
      const ok = await applyChange(
        async () => {
          await callApi((api) =>
            api.admin.updateRetention({
              payload: {
                trailRetentionDays: values.trail ?? data.settings.trailRetentionDays,
                softDeleteRetentionDays:
                  values.deleted ?? data.settings.softDeleteRetentionDays ?? 30,
              },
            }),
          )
          if (values.messages !== undefined) {
            await updateWorkspace({
              settings: { ...data.settings, messageRetentionDays: values.messages },
            })
          }
          await refresh()
        },
        t`Retention saved`,
      )
      if (ok) setTyped({})
    })
  }

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Retention`}>
      <SettingsScreen
        title={t`Retention`}
        description={t`How long records are kept before they are removed for good.`}
      >
        <Show when={workspace.data} fallback={<Skeleton class="h-48 w-full rounded-lg" />}>
          {(data) => (
            <form onSubmit={save}>
              <SettingsSection
                title={t`Retention periods`}
                description={t`Shorter periods free space; removed records cannot come back.`}
                footer={
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={Object.keys(typed()).length === 0}
                    loading={pending()}
                  >
                    {t`Save`}
                  </Button>
                }
              >
                <DaysRow
                  label={t`Audit log, in days`}
                  description={t`At least 30.`}
                  value={typed().trail ?? data().settings.trailRetentionDays}
                  min={1}
                  max={3650}
                  error={trailError()}
                  onInput={(value) => {
                    setTrailError(undefined)
                    if (value !== null) setTyped((current) => ({ ...current, trail: value }))
                  }}
                />
                <DaysRow
                  label={t`Deleted items, in days`}
                  description={t`Deleted projects, docs and files can be restored until then.`}
                  value={typed().deleted ?? data().settings.softDeleteRetentionDays ?? 30}
                  min={1}
                  max={3650}
                  onInput={(value) =>
                    value !== null && setTyped((current) => ({ ...current, deleted: value }))
                  }
                />
                <DaysRow
                  label={t`Chat messages, in days`}
                  description={t`Empty keeps messages forever.`}
                  value={
                    typed().messages === undefined
                      ? data().settings.messageRetentionDays
                      : typed().messages!
                  }
                  min={1}
                  max={3650}
                  onInput={(value) => setTyped((current) => ({ ...current, messages: value }))}
                />
              </SettingsSection>
            </form>
          )}
        </Show>
      </SettingsScreen>
    </Allowed>
  )
}
