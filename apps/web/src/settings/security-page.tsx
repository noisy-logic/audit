import type { IdentityLink, OwnSecurity, SessionInfo } from "@audit/domain/auth/schema"
import { Badge } from "@audit/kit/badge"
import { Banner } from "@audit/kit/banner"
import { Button } from "@audit/kit/button"
import { ConfirmDialog, Dialog } from "@audit/kit/dialog"
import { Field, FieldError, Input } from "@audit/kit/field"
import { SettingsRow, SettingsSection } from "@audit/kit/settings"
import { DataTable } from "@audit/kit/table"
import { identitiesQuery, ownSecurityQuery, sessionsQuery } from "@audit/web-core/admin"
import { callApi } from "@audit/web-core/api"
import { formatDateTime } from "@audit/web-core/time"
import { keys, sessionQuery } from "@audit/web-core/queries"
import {
  addPasskey,
  changePassword,
  confirmTwoFactor,
  deletePasskey,
  disableTwoFactor,
  listPasskeys,
  newBackupCodes,
  startTwoFactor,
  totpSecret,
  type Passkey,
} from "@audit/web-core/self-service"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import KeyRound from "lucide-solid/icons/key-round"
import {
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  Show,
  Suspense,
  Switch,
} from "solid-js"
import { lazy } from "../lib/lazy.ts"
import { applyChange, SettingsScreen, usePending } from "./frame.tsx"
import { signInName } from "./sign-in-name.ts"

/** The QR code and its library load only on the step that shows them. */
const TotpQr = lazy(() => import("./totp-qr.tsx"))

/**
 * Security: the password, an authenticator app and passkeys (where the sign-in provider lets the
 * person change them here), the devices signed in, and the sign-ins linked to the account.
 */
export const SecurityPage = () => {
  const session = useQuery(() => sessionQuery)
  const security = useQuery(() => ownSecurityQuery)
  const base = () => security.data?.selfServicePath ?? null

  return (
    <SettingsScreen title={t`Security`} description={t`Protect your account and manage sign-ins.`}>
      <Show
        when={session.data?.twoFactorRequired === true && session.data.twoFactorEnabled === false}
      >
        <Banner tone="warning" title={t`Two-factor authentication is required`}>
          {t`This workspace requires two-factor authentication. Set it up below to keep using it.`}
        </Banner>
      </Show>
      <Show when={security.data}>
        {(own) => (
          <Show
            when={base()}
            fallback={
              <SettingsSection
                title={t`Sign-in`}
                description={t`Your password and second factor are managed by your sign-in provider.`}
              >
                <SettingsRow label={t`Provider`}>
                  <span class="text-base text-fg">{signInName(own().provider)}</span>
                </SettingsRow>
              </SettingsSection>
            }
          >
            {(path) => (
              <>
                <Show when={own().changePassword}>
                  <PasswordSection base={path()} />
                </Show>
                <Show when={own().secondFactor}>
                  <TwoFactorSection
                    base={path()}
                    enabled={session.data?.twoFactorEnabled === true}
                  />
                </Show>
                <Show when={own().passkeys}>
                  <PasskeysSection base={path()} />
                </Show>
              </>
            )}
          </Show>
        )}
      </Show>
      <SessionsSection />
      <IdentitiesSection security={security.data} />
    </SettingsScreen>
  )
}

const PasswordSection = (props: { base: string }) => {
  const currentId = createUniqueId()
  const nextId = createUniqueId()
  const [current, setCurrent] = createSignal("")
  const [next, setNext] = createSignal("")
  const [error, setError] = createSignal<string>()
  const [pending, run] = usePending()
  const queryClient = useQueryClient()

  const save = async (event: SubmitEvent) => {
    event.preventDefault()
    if (next().length < 10) {
      setError(t`Use at least 10 characters.`)
      return
    }
    setError(undefined)
    const ok = await run(() =>
      applyChange(
        () =>
          changePassword(props.base, current(), next()).then(() =>
            queryClient.invalidateQueries({ queryKey: sessionsQuery.queryKey }),
          ),
        t`Password changed. Your other sessions were signed out.`,
      ),
    )
    if (ok) {
      setCurrent("")
      setNext("")
    } else setError(t`That did not work. Check your current password and try again.`)
  }

  return (
    <form onSubmit={(event) => void save(event)}>
      <SettingsSection
        title={t`Password`}
        description={t`Changing it signs you out on every other device.`}
        footer={
          <>
            <Show when={error()}>
              <FieldError>{error()}</FieldError>
            </Show>
            <Button
              type="submit"
              variant="primary"
              disabled={current() === "" || next() === ""}
              loading={pending()}
            >
              {t`Change password`}
            </Button>
          </>
        }
      >
        <SettingsRow label={t`Current password`} for={currentId}>
          <Input
            id={currentId}
            type="password"
            class="sm:w-72"
            autocomplete="current-password"
            value={current()}
            onInput={(event) => setCurrent(event.currentTarget.value)}
          />
        </SettingsRow>
        <SettingsRow label={t`New password`} description={t`At least 10 characters.`} for={nextId}>
          <Input
            id={nextId}
            type="password"
            class="sm:w-72"
            autocomplete="new-password"
            minLength={10}
            value={next()}
            onInput={(event) => setNext(event.currentTarget.value)}
          />
        </SettingsRow>
      </SettingsSection>
    </form>
  )
}

type TwoFactorStep =
  | { readonly step: "password"; readonly purpose: "enable" | "disable" | "codes" }
  | { readonly step: "verify"; readonly uri: string; readonly codes: ReadonlyArray<string> }
  | { readonly step: "codes"; readonly codes: ReadonlyArray<string> }

const TwoFactorSection = (props: { base: string; enabled: boolean }) => {
  const queryClient = useQueryClient()
  const formId = createUniqueId()
  const [flow, setFlow] = createSignal<TwoFactorStep | null>(null)
  const [password, setPassword] = createSignal("")
  const [code, setCode] = createSignal("")
  const [error, setError] = createSignal<string>()
  const [pending, run] = usePending()

  const open = (purpose: "enable" | "disable" | "codes") => {
    setPassword("")
    setCode("")
    setError(undefined)
    setFlow({ step: "password", purpose })
  }
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.session })
  const wrong = () => setError(t`That did not work. Check your password or code and try again.`)

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    const current = flow()
    if (current === null) return
    void run(async () => {
      try {
        if (current.step === "password" && current.purpose === "enable") {
          const started = await startTwoFactor(props.base, password())
          setFlow({ step: "verify", uri: started.totpURI, codes: started.backupCodes })
        } else if (current.step === "password" && current.purpose === "disable") {
          await disableTwoFactor(props.base, password())
          await refresh()
          setFlow(null)
          await applyChange(async () => undefined, t`Two-factor authentication is off`)
        } else if (current.step === "password") {
          const fresh = await newBackupCodes(props.base, password())
          setFlow({ step: "codes", codes: fresh.backupCodes })
        } else if (current.step === "verify") {
          await confirmTwoFactor(props.base, code().trim())
          await refresh()
          setFlow({ step: "codes", codes: current.codes })
        } else setFlow(null)
        setError(undefined)
      } catch {
        wrong()
      }
    })
  }

  const title = () => {
    const current = flow()
    if (current?.step === "verify") return t`Add your authenticator app`
    if (current?.step === "codes") return t`Your backup codes`
    if (current?.purpose === "disable") return t`Turn off two-factor authentication`
    if (current?.purpose === "codes") return t`New backup codes`
    return t`Set up two-factor authentication`
  }

  return (
    <SettingsSection
      title={t`Two-factor authentication`}
      description={t`A code from an authenticator app, asked after your password.`}
    >
      <SettingsRow
        label={props.enabled ? t`On` : t`Off`}
        description={
          props.enabled
            ? t`Each sign-in asks for a code. Keep your backup codes somewhere safe.`
            : t`Anyone with your password can sign in.`
        }
      >
        <Show
          when={props.enabled}
          fallback={<Button onClick={() => open("enable")}>{t`Set up`}</Button>}
        >
          <Button onClick={() => open("codes")}>{t`New backup codes`}</Button>
          <Button variant="secondary-destructive" onClick={() => open("disable")}>
            {t`Turn off`}
          </Button>
        </Show>
      </SettingsRow>
      <Dialog
        open={flow() !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setFlow(null)
        }}
        title={title()}
        size="md"
        footer={
          <>
            <Show when={flow()?.step !== "codes"}>
              <Button onClick={() => setFlow(null)}>{t`Cancel`}</Button>
            </Show>
            <Button type="submit" form={formId} variant="primary" loading={pending()}>
              {flow()?.step === "codes" ? t`Done` : t`Continue`}
            </Button>
          </>
        }
      >
        <form id={formId} class="flex flex-col gap-4" onSubmit={submit}>
          <Switch>
            <Match when={flow()?.step === "password"}>
              <Field
                label={t`Your password`}
                help={
                  flow()?.step === "password" &&
                  (flow() as { purpose: string }).purpose === "disable"
                    ? t`Without a second factor, anyone with your password can sign in.`
                    : undefined
                }
                error={error()}
              >
                <Input
                  type="password"
                  autocomplete="current-password"
                  required
                  value={password()}
                  onInput={(event) => setPassword(event.currentTarget.value)}
                />
              </Field>
            </Match>
            <Match when={flow()?.step === "verify" ? (flow() as { uri: string }) : undefined}>
              {(verify) => (
                <>
                  <p class="text-base text-fg">
                    {t`Scan the code with your authenticator app, or add an account there with the key. On this device, open the link instead.`}
                  </p>
                  <div class="flex flex-col items-start gap-4 sm:flex-row">
                    <Suspense fallback={<div class="size-40 shrink-0 rounded-md bg-fill" />}>
                      <TotpQr
                        uri={verify().uri}
                        label={t`QR code holding the key shown beside it`}
                      />
                    </Suspense>
                    <div class="flex min-w-0 flex-1 flex-col gap-2">
                      <span class="text-sm text-fg-subtle">{t`Key`}</span>
                      <code class="rounded-md bg-fill px-3 py-2 font-mono text-base break-all select-all">
                        {totpSecret(verify().uri)}
                      </code>
                      <a class="text-base text-accent underline" href={verify().uri}>
                        {t`Open in authenticator app`}
                      </a>
                    </div>
                  </div>
                  <Field label={t`Code from the app`} error={error()}>
                    <Input
                      inputmode="numeric"
                      autocomplete="one-time-code"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      required
                      value={code()}
                      onInput={(event) => setCode(event.currentTarget.value)}
                    />
                  </Field>
                </>
              )}
            </Match>
            <Match
              when={
                flow()?.step === "codes" ? (flow() as { codes: ReadonlyArray<string> }) : undefined
              }
            >
              {(shown) => (
                <>
                  <p class="text-base text-fg">
                    {t`Each code signs you in once if you lose your app. They are shown only now: store them safely.`}
                  </p>
                  <ul
                    class="grid grid-cols-2 gap-1 font-mono text-base"
                    aria-label={t`Backup codes`}
                  >
                    <For each={shown().codes}>{(entry) => <li>{entry}</li>}</For>
                  </ul>
                </>
              )}
            </Match>
          </Switch>
        </form>
      </Dialog>
    </SettingsSection>
  )
}

const PasskeysSection = (props: { base: string }) => {
  const queryClient = useQueryClient()
  const queryKey = ["auth", "passkeys"] as const
  const passkeys = useQuery(() => ({ queryKey, queryFn: () => listPasskeys(props.base) }))
  const [removing, setRemoving] = createSignal<Passkey | null>(null)
  const [pending, run] = usePending()
  const refresh = () => queryClient.invalidateQueries({ queryKey })

  const add = () =>
    run(() =>
      applyChange(
        async () => {
          const added = await addPasskey(props.base, navigator.platform || t`This device`)
          if (!added) throw new Error("cancelled")
          await refresh()
        },
        t`Passkey added`,
      ),
    )

  return (
    <SettingsSection
      title={t`Passkeys`}
      description={t`Sign in with your fingerprint, face or device PIN instead of a password.`}
      action={
        <Button size="sm" icon={KeyRound} loading={pending()} onClick={() => void add()}>
          {t`Add passkey`}
        </Button>
      }
    >
      <DataTable
        label={t`Passkeys`}
        rows={passkeys.isPending ? undefined : (passkeys.data ?? [])}
        rowId={(key) => key.id}
        rowLabel={(key) => key.name ?? t`Passkey`}
        empty={<p class="px-4 py-3 text-sm text-fg-subtle">{t`No passkeys yet.`}</p>}
        columns={[
          { id: "name", header: t`Name`, cell: (key) => key.name ?? t`Passkey` },
          {
            id: "added",
            header: t`Added`,
            phone: "labelled",
            cell: (key) => (
              <span class="whitespace-nowrap">{formatDateTime(new Date(key.createdAt))}</span>
            ),
          },
        ]}
        rowMenu={(key) => [{ label: t`Remove`, danger: true, onSelect: () => setRemoving(key) }]}
      />
      <ConfirmDialog
        open={removing() !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setRemoving(null)
        }}
        title={t`Remove this passkey?`}
        description={t`It no longer signs you in. Sign-ins with your password still work.`}
        confirmLabel={t`Remove passkey`}
        danger
        onConfirm={async () => {
          const key = removing()
          if (key !== null)
            await applyChange(
              () => deletePasskey(props.base, key.id).then(refresh),
              t`Passkey removed`,
            )
          setRemoving(null)
        }}
      />
    </SettingsSection>
  )
}

const describeDevice = (entry: SessionInfo) => {
  const agent = entry.userAgent ?? ""
  const browser = /Firefox\//.test(agent)
    ? "Firefox"
    : /Edg\//.test(agent)
      ? "Edge"
      : /Chrome\//.test(agent)
        ? "Chrome"
        : /Safari\//.test(agent)
          ? "Safari"
          : null
  const system = /Android/.test(agent)
    ? "Android"
    : /iPhone|iPad/.test(agent)
      ? "iOS"
      : /Mac OS X/.test(agent)
        ? "macOS"
        : /Windows/.test(agent)
          ? "Windows"
          : /Linux/.test(agent)
            ? "Linux"
            : null
  return [browser, system].filter(Boolean).join(" · ") || t`Unknown device`
}

/** Sessions listed until the person asks for all of them. */
const NEWEST = 10

/** A session from this machine (the server itself) has a loopback address: said in words. */
const LOOPBACK = /^(::1|127\.\d+\.\d+\.\d+|::ffff:127\.\d+\.\d+\.\d+)$/

const SessionsSection = () => {
  const queryClient = useQueryClient()
  const sessions = useQuery(() => sessionsQuery)
  const [signingOut, setSigningOut] = createSignal(false)
  const [all, setAll] = createSignal(false)
  const refresh = () => queryClient.invalidateQueries({ queryKey: sessionsQuery.queryKey })
  const others = () => (sessions.data ?? []).filter((entry) => !entry.current).length
  // This device first, then the most recently active.
  const sorted = createMemo(() =>
    (sessions.data ?? []).toSorted(
      (a, b) =>
        Number(b.current) - Number(a.current) || b.lastSeenAt.getTime() - a.lastSeenAt.getTime(),
    ),
  )

  return (
    <SettingsSection
      title={t`Sessions`}
      description={t`Devices signed in to your account. Sign out any you do not recognise.`}
      action={
        <Show when={others() > 0}>
          <Button size="sm" variant="secondary-destructive" onClick={() => setSigningOut(true)}>
            {t`Sign out other sessions`}
          </Button>
        </Show>
      }
      footer={
        sorted().length > NEWEST ? (
          <Button size="sm" onClick={() => setAll(!all())}>
            {all() ? t`Show the newest ${NEWEST}` : t`Show all ${sorted().length}`}
          </Button>
        ) : undefined
      }
    >
      <DataTable
        label={t`Sessions`}
        rows={sessions.isPending ? undefined : all() ? sorted() : sorted().slice(0, NEWEST)}
        rowId={(entry) => entry.id}
        rowLabel={describeDevice}
        phone="stack"
        columns={[
          {
            id: "device",
            header: t`Device`,
            cell: (entry) => (
              <span class="flex items-center gap-2">
                <span>{describeDevice(entry)}</span>
                <Show when={entry.current}>
                  <Badge tone="success">{t`This device`}</Badge>
                </Show>
              </span>
            ),
          },
          {
            id: "ip",
            header: t`Address`,
            phone: "labelled",
            from: "lg",
            cell: (entry) =>
              entry.ipAddress !== null && LOOPBACK.test(entry.ipAddress) ? (
                <span class="whitespace-nowrap">{t`This server`}</span>
              ) : (
                <bdi>{entry.ipAddress ?? "—"}</bdi>
              ),
          },
          {
            id: "seen",
            header: t`Last active`,
            phone: "labelled",
            cell: (entry) => (
              <span class="whitespace-nowrap">{formatDateTime(entry.lastSeenAt)}</span>
            ),
          },
        ]}
        rowMenu={(entry) =>
          entry.current
            ? []
            : [
                {
                  label: t`Sign out`,
                  danger: true,
                  onSelect: () =>
                    void applyChange(
                      () =>
                        callApi((api) =>
                          api.authSession.revokeSession({
                            params: { sessionId: entry.id as never },
                          }),
                        ).then(refresh),
                      t`Signed out ${describeDevice(entry)}`,
                    ),
                },
              ]
        }
      />
      <ConfirmDialog
        open={signingOut()}
        onOpenChange={setSigningOut}
        title={t`Sign out other sessions?`}
        description={t`Every device but this one is signed out and needs your password again.`}
        confirmLabel={t`Sign out others`}
        danger
        onConfirm={async () => {
          await applyChange(
            () => callApi((api) => api.authSession.revokeOtherSessions()).then(refresh),
            t`Other sessions signed out`,
          )
          setSigningOut(false)
        }}
      />
    </SettingsSection>
  )
}

const linkSource = (link: IdentityLink) => {
  switch (link.linkedBy) {
    case "setup":
      return t`When the workspace was set up`
    case "invite":
      return t`When you joined`
    case "verified_email":
      return t`By your verified email`
    case "admin":
      return t`By an admin`
    case "switch":
      return t`When the sign-in provider changed`
    case "migration":
      return t`During an upgrade`
    case "cli":
      return t`On the server`
    case "reset":
      return t`With a password reset`
  }
}

const IdentitiesSection = (props: { security: OwnSecurity | undefined }) => {
  const queryClient = useQueryClient()
  const identities = useQuery(() => identitiesQuery)
  const refresh = () => queryClient.invalidateQueries({ queryKey: identitiesQuery.queryKey })

  return (
    <SettingsSection
      title={t`Connected accounts`}
      description={t`Sign-ins linked to your account. One you do not recognise can be removed.`}
    >
      <DataTable
        label={t`Connected accounts`}
        rows={identities.isPending ? undefined : (identities.data ?? [])}
        rowId={(link) => link.id}
        rowLabel={(link) => signInName(link.provider)}
        phone="stack"
        columns={[
          {
            id: "provider",
            header: t`Sign-in`,
            cell: (link) => (
              <span class="flex items-center gap-2">
                <span>{signInName(link.provider)}</span>
                <Show when={link.provider === props.security?.provider}>
                  <Badge>{t`In use`}</Badge>
                </Show>
                <Show when={link.confirmedAt === null}>
                  <Badge tone="warning">{t`Not confirmed`}</Badge>
                </Show>
              </span>
            ),
          },
          { id: "how", header: t`Linked`, phone: "labelled", cell: linkSource },
          {
            id: "when",
            header: t`On`,
            phone: "labelled",
            from: "lg",
            cell: (link) => <span class="whitespace-nowrap">{formatDateTime(link.createdAt)}</span>,
          },
        ]}
        rowMenu={(link) => [
          ...(link.confirmedAt === null
            ? [
                {
                  label: t`Confirm it is mine`,
                  onSelect: () =>
                    void applyChange(
                      () =>
                        callApi((api) =>
                          api.authSession.confirmIdentity({ params: { linkId: link.id as never } }),
                        ).then(refresh),
                      t`Sign-in confirmed`,
                    ),
                },
              ]
            : []),
          {
            label: t`Remove`,
            danger: true,
            disabled: link.provider === props.security?.provider,
            onSelect: () =>
              void applyChange(
                () =>
                  callApi((api) =>
                    api.authSession.removeIdentity({ params: { linkId: link.id as never } }),
                  ).then(refresh),
                t`Sign-in removed`,
              ),
          },
        ]}
      />
    </SettingsSection>
  )
}
