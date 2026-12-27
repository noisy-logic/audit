import { Button } from "@audit/kit/button"
import { RadioGroup, Switch } from "@audit/kit/choice"
import { Textarea } from "@audit/kit/field"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { holds } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { keys, sessionQuery, workspaceQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { createSignal, createUniqueId, Show } from "solid-js"
import { Allowed, applyChange, SettingsScreen, usePending } from "../settings/frame.tsx"
import { SignInProvider } from "./sign-in-provider.tsx"

/**
 * Security: who may sign up, the password check, and (for the owner) the sign-in provider, its
 * test and the switch to it. `provider`: the provider a test sign-in by redirect came back for.
 */
export const AdminSecurityPage = (props: { provider?: string }) => {
  const queryClient = useQueryClient()
  const session = useQuery(() => sessionQuery)
  const workspace = useQuery(() => workspaceQuery)
  const domainsId = createUniqueId()
  const [mode, setMode] = createSignal<"closed" | "domains">()
  const [domains, setDomains] = createSignal<string>()
  const [pending, run] = usePending()
  const policy = () => workspace.data?.signupPolicy
  const save = (next: { mode?: "closed" | "domains"; domains?: string; check?: boolean }) => {
    const data = workspace.data
    if (data === undefined) return Promise.resolve(false)
    const list = (next.domains ?? domains() ?? data.signupPolicy.domains.join("\n"))
      .split(/[\s,]+/)
      .map((domain) => domain.trim().toLowerCase())
      .filter((domain) => domain !== "")
    return applyChange(
      () =>
        callApi((api) =>
          api.admin.updateSecurity({
            payload: {
              signupPolicy: { mode: next.mode ?? mode() ?? data.signupPolicy.mode, domains: list },
              breachedPasswordCheck: next.check ?? data.settings.breachedPasswordCheck ?? false,
            },
          }),
        ).then(() => queryClient.invalidateQueries({ queryKey: keys.workspace })),
      t`Security settings saved`,
    )
  }

  return (
    <Allowed when={holds(session.data ?? undefined, "workspace.settings")} title={t`Security`}>
      <SettingsScreen title={t`Security`} description={t`Who can join and how people sign in.`}>
        <Show when={workspace.data}>
          {(data) => (
            <>
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void run(async () => {
                    if (await save({})) {
                      setMode(undefined)
                      setDomains(undefined)
                    }
                  })
                }}
              >
                <SettingsSection
                  title={t`Sign-up`}
                  description={t`Choose who can create an account on this workspace.`}
                  footer={
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={mode() === undefined && domains() === undefined}
                      loading={pending()}
                    >
                      {t`Save`}
                    </Button>
                  }
                >
                  <div class="px-4 py-3">
                    <RadioGroup
                      label={t`Sign-up policy`}
                      value={mode() ?? policy()?.mode}
                      onChange={(value) => setMode(value as "closed" | "domains")}
                      options={[
                        { value: "closed", label: t`Closed: people join only by invitation` },
                        {
                          value: "domains",
                          label: t`Open to listed email domains`,
                          description: t`An admin approves each sign-up before the account exists.`,
                        },
                      ]}
                    />
                  </div>
                  <Show when={(mode() ?? policy()?.mode) === "domains"}>
                    <SettingsRow
                      label={t`Allowed email domains`}
                      description={t`One domain per line or comma separated.`}
                      for={domainsId}
                      stacked
                    >
                      <Textarea
                        id={domainsId}
                        rows={3}
                        class="w-full"
                        value={domains() ?? data().signupPolicy.domains.join("\n")}
                        onInput={(event) => setDomains(event.currentTarget.value)}
                      />
                    </SettingsRow>
                  </Show>
                </SettingsSection>
              </form>
              <SettingsSection
                title={t`Passwords`}
                description={t`At least 10 characters for everyone.`}
              >
                <SettingsRow
                  label={t`Check passwords against breach lists`}
                  description={t`Refuses passwords known from leaks. Only a short hash prefix leaves the server.`}
                >
                  <Switch
                    label={t`Check passwords against breach lists`}
                    hideLabel
                    checked={data().settings.breachedPasswordCheck ?? false}
                    onChange={(on) => void save({ check: on })}
                  />
                </SettingsRow>
              </SettingsSection>
            </>
          )}
        </Show>
        <Show when={session.data?.role === "owner"}>
          <SignInProvider returnedFor={props.provider} />
        </Show>
      </SettingsScreen>
    </Allowed>
  )
}
