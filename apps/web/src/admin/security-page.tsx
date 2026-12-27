import type { DryRunReport, ProviderInfo } from "@audit/domain/auth/schema"
import { Badge } from "@audit/kit/badge"
import { Banner } from "@audit/kit/banner"
import { Button } from "@audit/kit/button"
import { RadioGroup, Switch } from "@audit/kit/choice"
import { ConfirmDialog } from "@audit/kit/dialog"
import { Input, Textarea } from "@audit/kit/field"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { holds, providersQuery } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { keys, sessionQuery, workspaceQuery } from "@audit/web-core/queries"
import { withProof } from "@audit/web-core/reauth"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { createSignal, createUniqueId, For, Show } from "solid-js"
import { Allowed, applyChange, SettingsScreen, usePending } from "../settings/frame.tsx"

/**
 * Security: who may sign up, the password check, and (for the owner) the sign-in provider, its
 * test and the switch to it.
 */
export const AdminSecurityPage = () => {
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
          <SignInProvider />
        </Show>
      </SettingsScreen>
    </Allowed>
  )
}

const outcomeText = (outcome: DryRunReport["people"][number]["outcome"]) => {
  switch (outcome) {
    case "linked":
      return t`Already linked`
    case "links_by_email":
      return t`Links by verified email`
    case "joins_by_invite":
      return t`Joins by invite`
    case "needs_admin":
      return t`Needs linking by hand`
    case "no_account":
      return t`No account there`
    case "cannot_tell":
      return t`Cannot tell`
    case "deactivated":
      return t`Deactivated`
  }
}

const outcomeTone = (outcome: DryRunReport["people"][number]["outcome"]) =>
  outcome === "linked" || outcome === "links_by_email" || outcome === "joins_by_invite"
    ? ("success" as const)
    : outcome === "deactivated"
      ? ("neutral" as const)
      : ("warning" as const)

/**
 * The sign-in provider, for the owner: choose one, fill in and save its settings, check the
 * connection, see who would match before switching, and switch. Recovery is only from the server.
 */
const SignInProvider = () => {
  const queryClient = useQueryClient()
  const overview = useQuery(() => providersQuery)
  const [chosen, setChosen] = createSignal<string>()
  const provider = () =>
    overview.data?.providers.find((entry) => entry.id === (chosen() ?? overview.data?.provider))
  const text = (value: ProviderInfo["label"]) => localized(value, i18n.locale)

  return (
    <>
      <Show when={overview.data?.recoveryMode === true}>
        <Banner tone="warning" title={t`Recovery mode`}>
          {t`Only the owner can sign in until recovery mode is turned off on the server.`}
        </Banner>
      </Show>
      <SettingsSection
        title={t`Sign-in provider`}
        description={t`Where people sign in. If it ever locks you out, recovery works only from the server: run audit auth recover there.`}
      >
        <Show when={overview.data}>
          {(data) => (
            <div class="px-4 py-3">
              <RadioGroup
                label={t`Provider`}
                value={chosen() ?? data().provider}
                onChange={setChosen}
                options={data().providers.map((entry) => ({
                  value: entry.id,
                  label: entry.active ? `${text(entry.label)} · ${t`In use`}` : text(entry.label),
                }))}
              />
            </div>
          )}
        </Show>
      </SettingsSection>
      <Show when={provider()} keyed>
        {(entry) => (
          <ProviderSettings
            provider={entry}
            onChanged={() => queryClient.invalidateQueries({ queryKey: providersQuery.queryKey })}
          />
        )}
      </Show>
    </>
  )
}

const ProviderSettings = (props: { provider: ProviderInfo; onChanged: () => Promise<unknown> }) => {
  const [values, setValues] = createSignal<Record<string, unknown>>({})
  const [linkByEmail, setLinkByEmail] = createSignal(props.provider.linkByEmail)
  const [report, setReport] = createSignal<DryRunReport>()
  const [checks, setChecks] =
    createSignal<ReadonlyArray<{ name: string; ok: boolean; message: string }>>()
  const [switching, setSwitching] = createSignal(false)
  const [saving, save] = usePending()
  const [checking, check] = usePending()
  const [running, dryRun] = usePending()
  const id = () => props.provider.id as never
  const text = (value: ProviderInfo["label"]) => localized(value, i18n.locale)
  const valueOf = (name: string) => values()[name] ?? props.provider.settings[name]

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    void save(() =>
      applyChange(
        () =>
          withProof("auth.settings", (headers) =>
            callApi(
              (api) =>
                api.authAdmin.saveSettings({
                  params: { providerId: id() },
                  payload: {
                    settings: { ...props.provider.settings, ...values() },
                    linkByEmail: linkByEmail(),
                  },
                }),
              undefined,
              headers,
            ),
          ).then(() => {
            setValues({})
            setReport(undefined)
            return props.onChanged()
          }),
        t`Provider settings saved`,
      ),
    )
  }

  return (
    <>
      <form onSubmit={submit}>
        <SettingsSection
          title={t`Settings of ${text(props.provider.label)}`}
          description={
            props.provider.redirectUri === null
              ? t`Saved settings take effect after a switch, or at once for the provider in use.`
              : t`Give the provider this return address: ${props.provider.redirectUri}`
          }
          footer={
            <Button type="submit" variant="primary" loading={saving()}>
              {t`Save provider settings`}
            </Button>
          }
        >
          <For each={props.provider.fields}>
            {(field) => {
              const fieldId = createUniqueId()
              return (
                <SettingsRow
                  label={text(field.label)}
                  description={field.help === undefined ? undefined : text(field.help)}
                  for={fieldId}
                  stacked={field.kind === "list"}
                >
                  <Show
                    when={field.kind === "boolean"}
                    fallback={
                      field.kind === "list" ? (
                        <Textarea
                          id={fieldId}
                          rows={3}
                          class="w-full"
                          value={(
                            (valueOf(field.name) as ReadonlyArray<string> | undefined) ?? []
                          ).join("\n")}
                          onInput={(event) =>
                            setValues((current) => ({
                              ...current,
                              [field.name]: event.currentTarget.value
                                .split("\n")
                                .filter((line) => line.trim() !== ""),
                            }))
                          }
                        />
                      ) : (
                        <Input
                          id={fieldId}
                          class="sm:w-80"
                          type={
                            field.kind === "secret"
                              ? "password"
                              : field.kind === "number"
                                ? "number"
                                : field.kind === "url"
                                  ? "url"
                                  : "text"
                          }
                          required={
                            field.required &&
                            !(
                              field.kind === "secret" &&
                              props.provider.secretsSet.includes(field.name)
                            )
                          }
                          placeholder={
                            field.kind === "secret" &&
                            props.provider.secretsSet.includes(field.name)
                              ? t`Set; leave empty to keep it`
                              : undefined
                          }
                          autocomplete="off"
                          value={
                            field.kind === "secret"
                              ? ((values()[field.name] as string | undefined) ?? "")
                              : String(valueOf(field.name) ?? "")
                          }
                          onInput={(event) => {
                            const raw = event.currentTarget.value
                            setValues((current) => ({
                              ...current,
                              [field.name]: field.kind === "number" ? Number(raw) : raw,
                            }))
                          }}
                        />
                      )
                    }
                  >
                    <Switch
                      label={text(field.label)}
                      hideLabel
                      checked={valueOf(field.name) === true}
                      onChange={(on) => setValues((current) => ({ ...current, [field.name]: on }))}
                    />
                  </Show>
                </SettingsRow>
              )
            }}
          </For>
          <SettingsRow
            label={t`Link accounts by verified email`}
            description={t`Your choice: someone the provider says owns an address already in the workspace is signed in as that person. Off: an admin links each one by hand.`}
          >
            <Switch
              label={t`Link accounts by verified email`}
              hideLabel
              checked={linkByEmail()}
              onChange={setLinkByEmail}
            />
          </SettingsRow>
        </SettingsSection>
      </form>

      <SettingsSection
        title={t`Test before switching`}
        description={t`Check the connection, then see who would match before anyone is moved.`}
      >
        <Show when={props.provider.capabilities.includes("connection_test")}>
          <SettingsRow
            label={t`Connection`}
            description={
              checks() === undefined
                ? t`Asks the provider whether these settings reach it.`
                : checks()!.every((entry) => entry.ok)
                  ? t`Every check passed.`
                  : t`Some checks failed; see below.`
            }
          >
            <Button
              loading={checking()}
              onClick={() =>
                void check(async () => {
                  try {
                    const result = await callApi((api) =>
                      api.authAdmin.check({ params: { providerId: id() } }),
                    )
                    setChecks(
                      result.checks.map((entry) => ({
                        name: text(entry.name),
                        ok: entry.ok,
                        message: text(entry.message),
                      })),
                    )
                  } catch {
                    setChecks([
                      { name: t`Connection`, ok: false, message: t`The provider did not answer.` },
                    ])
                  }
                })
              }
            >
              {t`Check connection`}
            </Button>
          </SettingsRow>
          <For each={checks()}>
            {(entry) => (
              <SettingsRow label={entry.name} description={entry.message}>
                <Badge tone={entry.ok ? "success" : "danger"} dot>
                  {entry.ok ? t`Passed` : t`Failed`}
                </Badge>
              </SettingsRow>
            )}
          </For>
        </Show>
        <SettingsRow
          label={t`Who would match`}
          description={t`For every member: whether they can sign in after the switch, and how.`}
        >
          <Button
            loading={running()}
            onClick={() =>
              void dryRun(() =>
                applyChange(
                  async () => {
                    setReport(
                      await callApi((api) =>
                        api.authAdmin.dryRun({ params: { providerId: id() } }),
                      ),
                    )
                  },
                  t`Report ready`,
                ),
              )
            }
          >
            {t`Run the report`}
          </Button>
        </SettingsRow>
        <Show when={report()}>
          {(data) => (
            <>
              <Show when={data().blocker}>
                <div class="px-4 py-3">
                  <Banner tone="danger" title={t`The switch is blocked`}>
                    {data().blocker}
                  </Banner>
                </div>
              </Show>
              <DataTable
                label={t`Who would match`}
                rows={data().people}
                rowId={(person) => person.userId}
                rowLabel={(person) => person.name}
                phone="stack"
                columns={[
                  {
                    id: "person",
                    header: t`Person`,
                    cell: (person) => (
                      <span class="flex min-w-0 flex-col">
                        <span class="truncate" dir="auto">
                          {person.name}
                        </span>
                        <span class="truncate text-sm text-fg-subtle">{person.email}</span>
                      </span>
                    ),
                  },
                  {
                    id: "outcome",
                    header: t`After the switch`,
                    width: "w-52",
                    phone: "labelled",
                    cell: (person) => (
                      <Badge tone={outcomeTone(person.outcome)}>
                        {outcomeText(person.outcome)}
                      </Badge>
                    ),
                  },
                ]}
              />
            </>
          )}
        </Show>
      </SettingsSection>

      <Show when={!props.provider.active}>
        <SettingsSection
          title={t`Switch to ${text(props.provider.label)}`}
          description={t`Everyone signs in there from now on; current sessions end.`}
        >
          <SettingsRow
            label={t`Switch provider`}
            description={
              report() === undefined
                ? t`Run the report first.`
                : t`Link yourself first so you are not locked out.`
            }
          >
            <Button
              onClick={() =>
                void applyChange(
                  () =>
                    withProof("auth.settings", (headers) =>
                      callApi(
                        (api) => api.authAdmin.linkOwner({ params: { providerId: id() } }),
                        undefined,
                        headers,
                      ),
                    ),
                  t`Your account is linked`,
                )
              }
            >
              {t`Link my account`}
            </Button>
            <Button
              variant="destructive"
              disabled={report() === undefined || report()!.blocker !== null}
              onClick={() => setSwitching(true)}
            >
              {t`Switch`}
            </Button>
          </SettingsRow>
        </SettingsSection>
        <ConfirmDialog
          open={switching()}
          onOpenChange={setSwitching}
          title={t`Switch sign-in to ${text(props.provider.label)}?`}
          description={t`Every session ends and people sign in there. Those marked "Needs linking by hand" cannot sign in until an admin links them.`}
          confirmLabel={t`Switch`}
          danger
          onConfirm={async () => {
            const digest = report()?.digest
            if (digest !== undefined)
              await applyChange(
                () =>
                  withProof("auth.settings", (headers) =>
                    callApi(
                      (api) =>
                        api.authAdmin.activate({
                          params: { providerId: id() },
                          payload: { digest },
                        }),
                      undefined,
                      headers,
                    ),
                  ).then(props.onChanged),
                t`Sign-in provider switched`,
              )
            setSwitching(false)
          }}
        />
      </Show>
    </>
  )
}
