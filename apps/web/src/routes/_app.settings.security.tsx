import { t as tMacro } from "@lingui/core/macro"
import { Trans, useLingui } from "@lingui/react/macro"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import QRCode from "qrcode"
import { useEffect, useState, type FormEvent } from "react"
import { Button } from "@audit/ui/button.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { Label } from "@audit/ui/label.tsx"
import {
  Copy,
  KeyRound,
  Laptop,
  LogOut,
  ShieldCheck,
  ShieldOff,
  Smartphone,
  Trash2,
} from "lucide-react"
import { toast } from "sonner"
import { ConfirmDialog } from "../components/actions/confirm-dialog.tsx"
import {
  EmptyState,
  ErrorMessage,
  LoadingRows,
  PageHeader,
  SettingsCard,
} from "../components/feedback.tsx"
import { TextField } from "../components/form.tsx"
import { StatusBadge } from "../components/settings/parts.tsx"
import { useMe } from "../components/use-me.ts"
import { formatDate } from "@audit/web-core/format"
import { authClient } from "../lib/auth.ts"
import { relativeTime } from "@audit/web-core/inbox"
import { keys } from "@audit/web-core/queries"

export const Route = createFileRoute("/_app/settings/security")({
  staticData: { crumb: () => ({ label: tMacro`Security` }) },
  component: SecurityPage,
})

/** Password policy minimum; mirrors the `Password` schema in `@audit/domain/identity/schema`. */
const MIN_PASSWORD_LENGTH = 10

type AuthResult = {
  error: { message?: string | undefined; status?: number | undefined } | null
  data?: unknown
}

function SecurityPage() {
  const { t } = useLingui()
  const me = useMe()
  return (
    <>
      <PageHeader title={t`Security`} description={t`Protect your account and manage sign-ins.`} />
      <div className="space-y-6">
        {me.twoFactorRequired && (
          <p
            role="alert"
            className="flex items-start gap-3 rounded-lg border border-warning/50 bg-warning/10 p-4"
          >
            <ShieldOff aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
            <Trans>
              This workspace requires two-factor authentication. Set it up below to continue using
              audit.
            </Trans>
          </p>
        )}
        <PasswordCard email={me.email} />
        <TwoFactorCard enabled={me.twoFactorEnabled} />
        <PasskeysCard />
        <SessionsCard />
        {me.twoFactorEnabled && <TurnOffTwoFactorCard />}
      </div>
    </>
  )
}

/**
 * Hidden username field: password managers pair the new password with this account when they
 * see it in the same form.
 */
function UsernameHint({ email }: { readonly email: string }) {
  return (
    <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
  )
}

function PasswordCard({ email }: { readonly email: string }) {
  const { t } = useLingui()
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [repeat, setRepeat] = useState("")
  const [signOutOthers, setSignOutOthers] = useState(true)
  const [submitted, setSubmitted] = useState(false)
  const [wrongCurrent, setWrongCurrent] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  const tooShort = next.length > 0 && next.length < MIN_PASSWORD_LENGTH
  const mismatch = repeat.length > 0 && repeat !== next
  const ready = current !== "" && next.length >= MIN_PASSWORD_LENGTH && repeat === next

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSubmitted(true)
    if (!ready) return
    setBusy(true)
    setFailed(null)
    setWrongCurrent(false)
    try {
      const result = await authClient.changePassword({
        currentPassword: current,
        newPassword: next,
        revokeOtherSessions: signOutOthers,
      })
      if (result.error) {
        if (result.error.code === "INVALID_PASSWORD") setWrongCurrent(true)
        else if (result.error.status === 429)
          setFailed(t`Too many attempts. Wait a moment and try again.`)
        else setFailed(t`The password could not be changed. It may not meet the workspace rules.`)
        return
      }
      setCurrent("")
      setNext("")
      setRepeat("")
      setSubmitted(false)
      setDone(true)
    } catch {
      setFailed(t`Cannot reach the server. Check your connection.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsCard
      title={t`Password`}
      description={t`Change the password you sign in with. You need the current one.`}
      onSubmit={(event) => void onSubmit(event)}
      footerNote={done ? t`Password changed.` : undefined}
      footer={
        <Button type="submit" disabled={busy || current === "" || next === ""}>
          {busy ? t`Changing…` : t`Change password`}
        </Button>
      }
    >
      <UsernameHint email={email} />
      <TextField
        name="currentPassword"
        type="password"
        width="md"
        label={t`Current password`}
        autoComplete="current-password"
        value={current}
        error={
          wrongCurrent
            ? t`That is not your current password.`
            : submitted && current === ""
              ? t`Enter your current password.`
              : undefined
        }
        onChange={(event) => {
          setCurrent(event.currentTarget.value)
          setWrongCurrent(false)
          setDone(false)
        }}
      />
      <TextField
        name="newPassword"
        type="password"
        width="md"
        label={t`New password`}
        autoComplete="new-password"
        minLength={MIN_PASSWORD_LENGTH}
        value={next}
        hint={t`At least ${MIN_PASSWORD_LENGTH} characters.`}
        error={
          tooShort && submitted ? t`Use at least ${MIN_PASSWORD_LENGTH} characters.` : undefined
        }
        onChange={(event) => {
          setNext(event.currentTarget.value)
          setDone(false)
        }}
      />
      <TextField
        name="repeatPassword"
        type="password"
        width="md"
        label={t`Repeat new password`}
        autoComplete="new-password"
        value={repeat}
        error={mismatch ? t`The passwords do not match.` : undefined}
        onChange={(event) => setRepeat(event.currentTarget.value)}
      />
      <div className="flex items-center gap-2">
        <Checkbox
          id="signOutOthers"
          checked={signOutOthers}
          onCheckedChange={(checked) => setSignOutOthers(checked === true)}
        />
        <Label htmlFor="signOutOthers" className="font-normal">
          <Trans>Sign out my other devices</Trans>
        </Label>
      </div>
      {failed !== null && (
        <p role="alert" className="text-sm text-danger">
          {failed}
        </p>
      )}
    </SettingsCard>
  )
}

function BackupCodes({ codes }: { readonly codes: ReadonlyArray<string> }) {
  const { t } = useLingui()
  const copy = () =>
    navigator.clipboard.writeText(codes.join("\n")).then(
      () => toast.success(t`Backup codes copied`),
      () => toast.error(t`Could not copy`),
    )
  return (
    <div className="space-y-2 rounded-md border border-hairline bg-elevated p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">
          <Trans>Backup codes (shown once; store them safely)</Trans>
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
          <Copy aria-hidden="true" />
          <Trans>Copy</Trans>
        </Button>
      </div>
      <ul className="grid grid-cols-2 gap-1 font-mono text-sm">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
    </div>
  )
}

/** Runs a Better Auth call, turning its result into an error message for the card. */
function useAuthRun() {
  const { t } = useLingui()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (action: () => Promise<AuthResult>) => {
    setBusy(true)
    setError(null)
    try {
      const result = await action()
      if (result.error) {
        setError(t`That did not work. Check your password or code and try again.`)
        return null
      }
      return result
    } catch {
      setError(t`Cannot reach the server. Check your connection.`)
      return null
    } finally {
      setBusy(false)
    }
  }
  return { error, busy, run }
}

function TwoFactorCard({ enabled }: { readonly enabled: boolean }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const { error, busy, run } = useAuthRun()
  const [password, setPassword] = useState("")
  const [setup, setSetup] = useState<{ uri: string; backupCodes: ReadonlyArray<string> } | null>(
    null,
  )
  const [qr, setQr] = useState<string | null>(null)
  const [codes, setCodes] = useState<ReadonlyArray<string> | null>(null)
  const [code, setCode] = useState("")

  useEffect(() => {
    if (setup === null) return
    let cancelled = false
    void QRCode.toDataURL(setup.uri, { margin: 1, width: 192 }).then((url) => {
      if (!cancelled) setQr(url)
    })
    return () => {
      cancelled = true
    }
  }, [setup])

  const start = async () => {
    const result = await run(() => authClient.twoFactor.enable({ password }))
    const data = result?.data as { totpURI?: string; backupCodes?: string[] } | undefined
    if (data?.totpURI !== undefined) {
      setSetup({ uri: data.totpURI, backupCodes: data.backupCodes ?? [] })
      setPassword("")
    }
  }

  const confirm = async () => {
    if ((await run(() => authClient.twoFactor.verifyTotp({ code }))) === null) return
    await queryClient.invalidateQueries({ queryKey: keys.session })
    setCodes(setup?.backupCodes ?? [])
    setSetup(null)
    setCode("")
    toast.success(t`Two-factor authentication is on`)
  }

  const regenerate = async () => {
    const result = await run(() => authClient.twoFactor.generateBackupCodes({ password }))
    const data = result?.data as { backupCodes?: string[] } | undefined
    if (data?.backupCodes !== undefined) setCodes(data.backupCodes)
    setPassword("")
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (setup !== null) void confirm()
    else if (enabled) void regenerate()
    else void start()
  }

  const secret = setup === null ? null : new URL(setup.uri).searchParams.get("secret")

  return (
    <SettingsCard
      title={t`Two-factor authentication`}
      description={t`A code from an authenticator app at every sign-in, on top of your password.`}
      onSubmit={onSubmit}
      footer={
        setup !== null ? (
          <>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setSetup(null)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={busy || code.trim() === ""}>
              <Trans>Confirm</Trans>
            </Button>
          </>
        ) : (
          <Button
            type="submit"
            variant={enabled ? "outline" : "default"}
            disabled={busy || password === ""}
          >
            {enabled ? t`Generate new backup codes` : t`Set up two-factor`}
          </Button>
        )
      }
    >
      <div>
        {enabled ? (
          <StatusBadge tone="success" icon={ShieldCheck}>
            {t`On`}
          </StatusBadge>
        ) : (
          <StatusBadge tone="neutral" icon={ShieldOff}>
            {t`Off`}
          </StatusBadge>
        )}
      </div>
      {setup === null ? (
        <TextField
          name="twoFactorPassword"
          width="md"
          type="password"
          label={t`Current password`}
          autoComplete="current-password"
          hint={
            enabled
              ? t`New backup codes replace the old ones.`
              : t`Confirm it is you before setting up an authenticator app.`
          }
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
          {qr === null ? (
            <div className="size-48 rounded-md bg-recessed" aria-hidden="true" />
          ) : (
            <img
              src={qr}
              alt={t`QR code for your authenticator app`}
              width={192}
              height={192}
              className="rounded-md border border-hairline bg-white p-2"
            />
          )}
          <div className="min-w-0 space-y-3">
            <p>
              <Trans>Scan the code with your authenticator app, or enter this key:</Trans>
            </p>
            {secret !== null && (
              <code className="block rounded-md bg-recessed px-2 py-1.5 font-mono text-sm break-all">
                {secret}
              </code>
            )}
            <TextField
              name="code"
              width="xs"
              label={t`6-digit code`}
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(event) => setCode(event.currentTarget.value)}
            />
          </div>
        </div>
      )}
      {setup !== null && <BackupCodes codes={setup.backupCodes} />}
      {codes !== null && setup === null && <BackupCodes codes={codes} />}
      {error !== null && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </SettingsCard>
  )
}

function TurnOffTwoFactorCard() {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const { error, busy, run } = useAuthRun()
  const [password, setPassword] = useState("")
  const [confirming, setConfirming] = useState(false)

  const disable = async () => {
    setConfirming(false)
    if ((await run(() => authClient.twoFactor.disable({ password }))) === null) return
    await queryClient.invalidateQueries({ queryKey: keys.session })
    setPassword("")
    toast.success(t`Two-factor authentication is off`)
  }

  return (
    <SettingsCard
      tone="danger"
      title={t`Turn off two-factor`}
      description={t`Your account is protected by your password alone afterwards. Your backup codes stop working.`}
      onSubmit={(event) => {
        event.preventDefault()
        setConfirming(true)
      }}
      footer={
        <Button type="submit" variant="destructive" disabled={busy || password === ""}>
          <Trans>Turn off two-factor</Trans>
        </Button>
      }
    >
      <TextField
        name="disablePassword"
        width="md"
        type="password"
        label={t`Current password`}
        autoComplete="current-password"
        value={password}
        onChange={(event) => setPassword(event.currentTarget.value)}
      />
      {error !== null && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={confirming}
        title={t`Turn off two-factor authentication?`}
        description={t`Signing in will ask only for your password. If the workspace requires two-factor, you will have to set it up again before you can continue.`}
        confirmLabel={t`Turn off`}
        pending={busy}
        onOpenChange={setConfirming}
        onConfirm={() => void disable()}
      />
    </SettingsCard>
  )
}

function PasskeysCard() {
  const { t } = useLingui()
  const passkeys = authClient.useListPasskeys()
  const [name, setName] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null)

  const add = async () => {
    setError(null)
    setBusy(true)
    const trimmed = name.trim()
    const result = await authClient.passkey.addPasskey(trimmed === "" ? {} : { name: trimmed })
    setBusy(false)
    if (result.error) {
      setError(t`The passkey could not be added.`)
      return
    }
    setName("")
    toast.success(t`Passkey added`)
  }

  const remove = async (id: string) => {
    setRemoving(null)
    const result = await authClient.passkey.deletePasskey({ id })
    if (result.error) setError(t`The passkey could not be removed.`)
  }

  const list = passkeys.data ?? []

  return (
    <SettingsCard
      title={t`Passkeys`}
      description={t`Sign in with your device, without a password.`}
      onSubmit={(event) => {
        event.preventDefault()
        void add()
      }}
      footer={
        <Button type="submit" variant="outline" disabled={busy}>
          <KeyRound aria-hidden="true" />
          <Trans>Add passkey</Trans>
        </Button>
      }
    >
      {passkeys.isPending ? (
        <LoadingRows rows={2} />
      ) : list.length === 0 ? (
        <EmptyState
          size="sm"
          icon={KeyRound}
          title={t`No passkeys yet. Add one to sign in with your fingerprint, face or device PIN.`}
        />
      ) : (
        <ul className="divide-y divide-hairline rounded-md border border-hairline">
          {list.map((passkey) => {
            const label = passkey.name ?? t`Unnamed passkey`
            return (
              <li
                key={passkey.id}
                className="flex items-center justify-between gap-4 py-1 ps-3 pe-1"
              >
                <span className="min-w-0">
                  <span className="block truncate">{label}</span>
                  <span className="block text-sm text-fg-muted">
                    {t`Added ${formatDate(new Date(passkey.createdAt))}`}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t`Remove passkey ${label}`}
                  onClick={() => setRemoving({ id: passkey.id, name: label })}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      <TextField
        name="passkeyName"
        width="md"
        label={t`Name for a new passkey (optional)`}
        hint={t`For example "Work laptop", so you can tell them apart.`}
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
        maxLength={60}
      />
      {error !== null && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={removing !== null}
        title={t`Remove the passkey ${removing?.name ?? ""}?`}
        description={t`You can no longer sign in with it. Your password and other passkeys keep working.`}
        confirmLabel={t`Remove passkey`}
        onOpenChange={(open) => !open && setRemoving(null)}
        onConfirm={() => {
          if (removing !== null) void remove(removing.id)
        }}
      />
    </SettingsCard>
  )
}

/** "Firefox on Linux" from a user agent string; the raw string when nothing is recognised. */
function describeAgent(agent: string): { readonly label: string; readonly mobile: boolean } {
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /OPR\//.test(agent)
      ? "Opera"
      : /Firefox\//.test(agent)
        ? "Firefox"
        : /Chrome\//.test(agent)
          ? "Chrome"
          : /Safari\//.test(agent)
            ? "Safari"
            : undefined
  const os = /Android/.test(agent)
    ? "Android"
    : /iPhone|iPad|iPod/.test(agent)
      ? "iOS"
      : /Mac OS X/.test(agent)
        ? "macOS"
        : /Windows/.test(agent)
          ? "Windows"
          : /Linux/.test(agent)
            ? "Linux"
            : undefined
  const mobile = /Mobi|Android|iPhone|iPad/.test(agent)
  if (browser === undefined || os === undefined) return { label: agent, mobile }
  return { label: `${browser} · ${os}`, mobile }
}

function SessionsCard() {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const current = authClient.useSession().data?.session.token
  const [confirmingOthers, setConfirmingOthers] = useState(false)
  const sessions = useQuery({
    queryKey: ["auth", "sessions"],
    queryFn: async () => {
      const result = await authClient.listSessions()
      if (result.error) throw new Error(result.error.message ?? "sessions")
      return result.data
    },
  })

  const revoke = async (token: string) => {
    await authClient.revokeSession({ token })
    await queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] })
    toast.success(t`Signed out that device`)
  }

  const revokeOthers = async () => {
    setConfirmingOthers(false)
    await authClient.revokeOtherSessions()
    await queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] })
    toast.success(t`Other sessions signed out`)
  }

  // This device first, then the most recently active.
  const list = [...(sessions.data ?? [])].sort(
    (a, b) =>
      Number(b.token === current) - Number(a.token === current) ||
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  )
  const others = list.filter((session) => session.token !== current).length

  return (
    <SettingsCard
      title={t`Active sessions`}
      description={t`Devices currently signed in to your account. Sign out any you do not recognise.`}
      footer={
        <Button variant="outline" disabled={others === 0} onClick={() => setConfirmingOthers(true)}>
          <LogOut aria-hidden="true" />
          <Trans>Sign out other sessions</Trans>
        </Button>
      }
    >
      {sessions.isPending ? (
        <LoadingRows rows={2} />
      ) : sessions.isError ? (
        <ErrorMessage error={sessions.error} onRetry={() => void sessions.refetch()} />
      ) : (
        <ul className="divide-y divide-hairline rounded-md border border-hairline">
          {list.map((session) => {
            const agent = describeAgent(session.userAgent ?? "")
            const mine = session.token === current
            const Icon = agent.mobile ? Smartphone : Laptop
            const device = agent.label === "" ? t`Unknown device` : agent.label
            const lastActive = mine
              ? t`Active now`
              : t`Last active ${relativeTime(new Date(session.updatedAt))}`
            return (
              <li key={session.token} className="flex items-center gap-3 py-2 ps-3 pe-1">
                <Icon aria-hidden="true" className="size-5 shrink-0 text-fg-muted" />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-medium" title={session.userAgent ?? undefined}>
                      {device}
                    </span>
                    {mine && <StatusBadge tone="success">{t`This device`}</StatusBadge>}
                  </p>
                  <p className="text-sm text-fg-muted">
                    {[session.ipAddress, lastActive]
                      .filter((part) => part !== null && part !== undefined && part !== "")
                      .join(" · ")}
                  </p>
                </div>
                {!mine && (
                  <Button
                    variant="ghost"
                    size="sm"
                    // Several rows say "Sign out"; the name says which device.
                    aria-label={t`Sign out ${device} (${lastActive})`}
                    onClick={() => void revoke(session.token)}
                  >
                    <Trans>Sign out</Trans>
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <ConfirmDialog
        open={confirmingOthers}
        title={t`Sign out all other sessions?`}
        description={t`Every device except this one is signed out and must sign in again. This device stays signed in.`}
        confirmLabel={t`Sign out others`}
        onOpenChange={setConfirmingOthers}
        onConfirm={() => void revokeOthers()}
      />
    </SettingsCard>
  )
}
