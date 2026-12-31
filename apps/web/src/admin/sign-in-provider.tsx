import { BUILTIN_PROVIDER, type DryRunReport, type ProviderInfo } from "@audit/domain/auth/schema"
import { Badge } from "@audit/kit/badge"
import { Banner } from "@audit/kit/banner"
import { Button } from "@audit/kit/button"
import { RadioGroup, Switch } from "@audit/kit/choice"
import { ConfirmDialog } from "@audit/kit/dialog"
import { Field, FieldError, Input, Textarea } from "@audit/kit/field"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { providersQuery } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { refusal } from "@audit/web-core/actions/run"
import { localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import {
  minutesLeft,
  missingSteps,
  parseTestReturn,
  type SwitchStep,
  type TestedSignIn,
  testRefusal,
  type TestRefusal,
  type TestReturn,
  testRemaining,
} from "@audit/web-core/provider-switch"
import { withProof } from "@audit/web-core/reauth"
import { plural, t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import {
  createSignal,
  createUniqueId,
  For,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch as Choose,
} from "solid-js"
import { applyChange, usePending } from "../settings/frame.tsx"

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

/** Why a test sign-in by redirect came back refused, in the reader's words. */
const testRefusedText = (reason: string) => {
  switch (reason) {
    case "other_account":
      return t`That sign-in belongs to someone else, not to you. Sign in there with your own account.`
    case "expired":
      return t`The test took too long or the sign-in settings changed meanwhile. Try again.`
    case "browser":
      return t`The test came back in another browser. Start it again here.`
    case "session":
      return t`You signed in again while the test was under way. Start it again.`
    case "changed":
      return t`The provider's settings changed during the test. Try again.`
    case "unavailable":
      return t`The provider is not available on this server.`
    default:
      return t`The provider refused the test sign-in.`
  }
}

const refusedText = (why: TestRefusal) => {
  switch (why) {
    case "credentials":
      return t`The provider refused this email and password.`
    case "second_step":
      return t`Test with an account the provider signs in without a second step.`
    case "password_rule":
      return t`Choose a password of at least 10 characters that is not known from leaks.`
    case "other_account":
      return testRefusedText("other_account")
    case "changed":
      return testRefusedText("changed")
    case "limited":
      return t`Too many tries. Wait a moment, then try again.`
    case "unavailable":
      return t`The provider did not answer.`
    case "unknown":
      return t`Something went wrong`
  }
}

const stepText = (step: SwitchStep, label: string) => {
  switch (step) {
    case "save":
      return t`Save the settings above.`
    case "complete":
      return t`Complete the settings: ${label} refuses them as they are.`
    case "test":
      return t`Sign in as a test with your own account.`
    case "expired":
      return t`Your test sign-in has expired: sign in as a test again.`
    case "report":
      return t`Run the report of who would match.`
    case "blocked":
      return t`Resolve what blocks the switch, shown in the report.`
  }
}

/** A provider by name; the built-in one says what it is instead of its id. */
const providerName = (provider: ProviderInfo) =>
  provider.id === BUILTIN_PROVIDER
    ? t`Built-in sign-in (email and password)`
    : localized(provider.label, i18n.locale)

/**
 * The sign-in provider, for the owner: choose one, fill in and save its settings, check the
 * connection, sign in once as a test, see who would match, and switch. A test by redirect comes
 * back to this page with the provider in the address (`provider`) and its answer in the fragment.
 * Recovery is only from the server.
 */
export const SignInProvider = (props: { returnedFor?: string }) => {
  const queryClient = useQueryClient()
  const overview = useQuery(() => providersQuery)
  const [chosen, setChosen] = createSignal<string | undefined>(props.returnedFor)
  // A test by redirect answers in the fragment once; taken off the address so a reload asks nothing.
  const returned = props.returnedFor === undefined ? null : parseTestReturn(window.location.hash)
  if (returned !== null) {
    history.replaceState(history.state, "", `${window.location.pathname}${window.location.search}`)
  }
  const providerId = () => chosen() ?? overview.data?.provider
  const provider = () => overview.data?.providers.find((entry) => entry.id === providerId())

  return (
    <>
      <Show when={overview.data?.recoveryMode === true}>
        <Banner tone="warning" title={t`Recovery mode`}>
          {t`Only the owner can sign in until recovery mode is turned off on the server.`}
        </Banner>
      </Show>
      <SettingsSection
        title={t`Sign-in provider`}
        description={
          <>
            {t`Where people sign in. If it ever locks you out, recover on the server with:`}{" "}
            <code class="rounded-sm bg-fill px-1 font-mono text-fg">audit auth recover</code>
          </>
        }
      >
        <Show when={overview.data}>
          {(data) => (
            <div class="px-4 py-3">
              <RadioGroup
                label={t`Provider`}
                value={providerId()}
                onChange={setChosen}
                options={data().providers.map((entry) => ({
                  value: entry.id,
                  label: entry.active
                    ? `${providerName(entry)} · ${t`In use`}`
                    : providerName(entry),
                }))}
              />
            </div>
          )}
        </Show>
      </SettingsSection>
      {/* Keyed by id: a refetch of the overview keeps what was typed, tested and reported. */}
      <Show when={provider()?.id} keyed>
        {(id) => (
          <ProviderSteps
            provider={provider()!}
            activeDigest={overview.data?.digest ?? null}
            returned={props.returnedFor === id ? returned : null}
            onChanged={() => queryClient.invalidateQueries({ queryKey: providersQuery.queryKey })}
          />
        )}
      </Show>
    </>
  )
}

const ProviderSteps = (props: {
  provider: ProviderInfo
  activeDigest: string | null
  returned: TestReturn | null
  onChanged: () => Promise<unknown>
}) => {
  const [values, setValues] = createSignal<Record<string, unknown>>({})
  const [linkByEmail, setLinkByEmail] = createSignal(props.provider.linkByEmail)
  const [report, setReport] = createSignal<DryRunReport>()
  const [checks, setChecks] =
    createSignal<ReadonlyArray<{ name: string; ok: boolean; message: string }>>()
  const [tested, setTested] = createSignal<TestedSignIn>()
  const [testError, setTestError] = createSignal<string>()
  const [switching, setSwitching] = createSignal(false)
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 5_000)
  onCleanup(() => clearInterval(timer))
  const [saving, save] = usePending()
  const [checking, check] = usePending()
  const [running, dryRun] = usePending()
  const [testing, test] = usePending()
  const stepsId = createUniqueId()
  const id = () => props.provider.id as never
  const text = (value: ProviderInfo["label"]) => localized(value, i18n.locale)
  const label = () => providerName(props.provider)
  const valueOf = (name: string) => values()[name] ?? props.provider.settings[name]
  const unsaved = () =>
    Object.keys(values()).length > 0 || linkByEmail() !== props.provider.linkByEmail
  const builtin = () => props.provider.id === BUILTIN_PROVIDER
  const byForm = () => builtin() || props.provider.capabilities.includes("credentials")
  const remaining = () => testRemaining(tested(), props.provider.digest, now())
  /** This draft is not what signs people in now: saving it made a switch necessary. */
  const switchNeeded = () =>
    !props.provider.active ||
    (props.provider.digest !== null && props.provider.digest !== props.activeDigest)
  const steps = () =>
    missingSteps({
      unsaved: unsaved(),
      digest: props.provider.digest,
      tested: tested(),
      report: report(),
      now: now(),
    })

  const runReport = async () => {
    const next = await callApi((api) => api.authAdmin.dryRun({ params: { providerId: id() } }))
    setReport(next)
    if (next.testedAt !== null) setTested({ digest: next.digest, at: next.testedAt })
  }

  // Back from the provider: a passed test shows with its time left (the report carries it).
  onMount(() => {
    const answer = props.returned
    if (answer === null) return
    if (answer._tag === "Refused") setTestError(testRefusedText(answer.reason))
    else void dryRun(() => runReport().catch(() => undefined))
  })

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
            return props.onChanged()
          }),
        t`Provider settings saved`,
      ),
    )
  }

  const testWithForm = (event: SubmitEvent) => {
    event.preventDefault()
    const element = event.currentTarget as HTMLFormElement
    const form = new FormData(element)
    const password = String(form.get("password") ?? "")
    void test(async () => {
      setTestError(undefined)
      try {
        const result = await callApi((api) =>
          api.authAdmin.test({
            params: { providerId: id() },
            payload: builtin()
              ? { _tag: "NewPassword", password }
              : { _tag: "Credentials", email: String(form.get("email") ?? ""), password },
          }),
        )
        setTested({ digest: result.digest, at: result.testedAt })
        element.reset()
        await runReport().catch(() => undefined)
      } catch (error) {
        setTestError(refusedText(testRefusal(error, builtin())))
      }
    })
  }

  const testByRedirect = () =>
    void test(async () => {
      setTestError(undefined)
      try {
        const started = await callApi((api) =>
          api.auth.redirectStart({
            payload: {
              purpose: "test",
              provider: id(),
              returnTo: `/admin/security?provider=${props.provider.id}`,
            },
          }),
        )
        window.location.assign(started.url)
      } catch (error) {
        setTestError(refusal(error))
      }
    })

  const testStatus = () => {
    if (remaining() > 0) {
      const minutes = minutesLeft(remaining())
      return plural(minutes, {
        one: "Signed in as you. The test counts for # more minute.",
        other: "Signed in as you. The test counts for # more minutes.",
      })
    }
    if (tested() !== undefined && tested()!.digest === props.provider.digest) {
      return stepText("expired", label())
    }
    return byForm()
      ? builtin()
        ? t`Pick a password to try the provider. Nobody else is signed in; switching makes it your password.`
        : t`Sign in with your own account at ${label()}. It signs nobody in and counts for 15 minutes.`
      : t`You go to ${label()}, sign in with your own account and come back here. It signs nobody in and counts for 15 minutes.`
  }

  return (
    <>
      {/* The built-in provider has nothing to set. */}
      <Show when={props.provider.fields.length > 0 || !builtin()}>
        <form onSubmit={submit}>
          <SettingsSection
            title={t`Settings of ${label()}`}
            description={
              props.provider.redirectUri === null
                ? t`Saved settings take effect after a switch, or at once for the provider in use.`
                : t`Give the provider this return address: ${props.provider.redirectUri}`
            }
            footer={
              <Button type="submit" variant="primary" disabled={!unsaved()} loading={saving()}>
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
                            class="w-full sm:w-80"
                            type={
                              field.kind === "secret"
                                ? "password"
                                : field.kind === "number"
                                  ? "number"
                                  : field.kind === "url"
                                    ? "url"
                                    : "text"
                            }
                            dir={field.kind === "url" || field.kind === "secret" ? "ltr" : "auto"}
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
                        onChange={(on) =>
                          setValues((current) => ({ ...current, [field.name]: on }))
                        }
                      />
                    </Show>
                  </SettingsRow>
                )
              }}
            </For>
            <Show when={!builtin()}>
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
            </Show>
          </SettingsSection>
        </form>
      </Show>

      <SettingsSection
        title={switchNeeded() ? t`Test before switching` : t`Test the provider in use`}
        description={
          switchNeeded()
            ? t`Check the connection, sign in once yourself, then see who would match before anyone is moved.`
            : t`Sign in once yourself to link your account here, for example after a recovery.`
        }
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
              disabled={unsaved()}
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

        <div class="flex flex-col gap-3 px-4 py-3">
          <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
            <div class="min-w-0 flex-1">
              <h3 class="text-base font-medium text-fg">{t`Test sign-in`}</h3>
              <p class="mt-0.5 text-sm text-fg-subtle" role="status">
                {testStatus()}
              </p>
            </div>
            <Show when={remaining() > 0}>
              <Badge tone="success" dot>
                {t`Tested`}
              </Badge>
            </Show>
          </div>
          <Choose>
            <Match when={unsaved()}>
              <p class="text-sm text-fg-subtle">{t`Save the settings first: the test uses the saved ones.`}</p>
            </Match>
            <Match when={props.provider.digest === null}>
              <p class="text-sm text-fg-subtle">{t`Complete the settings first.`}</p>
            </Match>
            <Match when={byForm()}>
              <form class="flex flex-wrap items-end gap-3" onSubmit={testWithForm}>
                <Show when={!builtin()}>
                  <Field label={t`Your email at ${label()}`} class="w-full sm:w-64">
                    <Input name="email" type="email" autocomplete="off" required dir="ltr" />
                  </Field>
                </Show>
                <Field
                  label={builtin() ? t`Your new password` : t`Your password at ${label()}`}
                  class="w-full sm:w-64"
                >
                  <Input
                    name="password"
                    type="password"
                    autocomplete={builtin() ? "new-password" : "off"}
                    minLength={builtin() ? 10 : undefined}
                    required
                  />
                </Field>
                <Button type="submit" loading={testing()}>
                  {t`Sign in as a test`}
                </Button>
              </form>
            </Match>
            <Match when={props.provider.capabilities.includes("redirect")}>
              <div>
                <Button loading={testing()} onClick={testByRedirect}>
                  {t`Sign in at ${label()} as a test`}
                </Button>
              </div>
            </Match>
          </Choose>
          <Show when={testError()}>
            <FieldError>{testError()}</FieldError>
          </Show>
        </div>

        <Show
          when={switchNeeded()}
          fallback={
            <SettingsRow
              label={t`Link my account`}
              description={t`Links your test sign-in to your account here, so you can sign in with it.`}
            >
              <Button
                disabled={remaining() === 0}
                onClick={() =>
                  void applyChange(
                    () =>
                      withProof("auth.settings", (headers) =>
                        callApi(
                          (api) => api.authAdmin.linkOwner({ params: { providerId: id() } }),
                          undefined,
                          headers,
                        ),
                      ).then(() => setTested(undefined)),
                    t`Your account is linked`,
                  )
                }
              >
                {t`Link my account`}
              </Button>
            </SettingsRow>
          }
        >
          <SettingsRow
            label={t`Who would match`}
            description={t`For every member: whether they can sign in after the switch, and how.`}
          >
            <Button
              loading={running()}
              disabled={unsaved() || props.provider.digest === null}
              onClick={() => void dryRun(() => applyChange(() => runReport(), t`Report ready`))}
            >
              {report() === undefined ? t`Run the report` : t`Run it again`}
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
                <Show when={!data().canListSubjects}>
                  <p class="px-4 py-3 text-sm text-fg-subtle">
                    {t`${label()} cannot list its people, so whether the others can sign in shows only when they try.`}
                  </p>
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
                          <Show when={person.reason}>
                            <span class="text-sm text-fg-subtle">{person.reason}</span>
                          </Show>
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
        </Show>
      </SettingsSection>

      <Show when={switchNeeded()}>
        <SettingsSection
          title={t`Switch to ${label()}`}
          description={t`Everyone signs in there from now on. Every session ends, yours too: you sign in again there and come back to this page.`}
        >
          <div class="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
            <div class="min-w-0 flex-1" id={stepsId}>
              <Show
                when={steps().length > 0}
                fallback={
                  <p class="text-base text-fg">{t`Ready. The switch also uses your test sign-in, so it is used up.`}</p>
                }
              >
                <p class="text-base font-medium text-fg">{t`Before you can switch:`}</p>
                <ul class="mt-1 list-disc ps-5 text-sm text-fg-subtle">
                  <For each={steps()}>{(step) => <li>{stepText(step, label())}</li>}</For>
                </ul>
              </Show>
            </div>
            <Button
              variant="destructive"
              aria-describedby={stepsId}
              disabled={steps().length > 0}
              onClick={() => setSwitching(true)}
            >
              {t`Switch`}
            </Button>
          </div>
        </SettingsSection>
        <ConfirmDialog
          open={switching()}
          onOpenChange={setSwitching}
          title={t`Switch sign-in to ${label()}?`}
          description={t`Every session ends, yours too, and people sign in there. Those marked "Needs linking by hand" cannot sign in until an admin links them.`}
          confirmLabel={t`Switch`}
          danger
          onConfirm={async () => {
            const digest = props.provider.digest
            if (digest === null) return
            const switched = await applyChange(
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
                ),
              t`Sign-in provider switched`,
            )
            setSwitching(false)
            // The switch ended this session too: sign in through the new provider, then back here.
            if (switched)
              window.location.assign(`/sign-in?redirect=${encodeURIComponent("/admin/security")}`)
            else {
              setTested(undefined)
              setReport(undefined)
            }
          }}
        />
      </Show>
    </>
  )
}
