import { useLingui, Trans } from "@lingui/react/macro"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router"
import { useEffect, useState, type FormEvent } from "react"
import { Button } from "@audit/ui/button.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Input } from "@audit/ui/input.tsx"
import { KeyRound } from "lucide-react"
import { AuthLayout, authLinkClass } from "../components/auth-layout.tsx"
import { formValue, TextField, useFormCheck } from "../components/form.tsx"
import { authClient } from "../lib/auth.ts"
import { clearPendingSignOut, pendingSignOut } from "@audit/web-core/sign-out"
import { subscribeOnline } from "@audit/web-core/connection"
import { sessionQuery, setupStatusQuery } from "@audit/web-core/queries"

export const Route = createFileRoute("/login")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.fetchQuery(sessionQuery).catch(() => null)
    if (me !== null) throw redirect({ to: "/" })
  },
  component: LoginPage,
})

type Step = "credentials" | "totp"

function LoginPage() {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [step, setStep] = useState<Step>("credentials")
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const setup = useQuery(setupStatusQuery)
  const fields = useFormCheck()
  // Signed out while offline: this browser kept nothing of theirs, the server's session still runs.
  const [leaving, setLeaving] = useState(() => pendingSignOut() !== null)
  useEffect(() => {
    if (!leaving) return
    // Asking for the session ends it as soon as the server answers (`sessionQuery`).
    const retry = () => {
      void queryClient
        .fetchQuery({ ...sessionQuery, staleTime: 0 })
        .catch(() => null)
        .then(() => setLeaving(pendingSignOut() !== null))
    }
    return subscribeOnline(retry)
  }, [leaving, queryClient])
  // A refused sign-in shows under the last field, where the field's own error would be.
  const codeError = failed ?? fields.errorFor("code")
  const passwordError = failed ?? fields.errorFor("password")

  // Whatever is cached belongs to the session before this one, possibly another person's.
  const finish = async () => {
    // Signing in again replaces a session that ended only on this browser.
    clearPendingSignOut()
    queryClient.removeQueries()
    await navigate({ to: "/" })
  }

  // A 429 is the sign-in rate limit, not wrong details: say so, or people retry and stay locked out.
  const failureMessage = (error: { readonly status?: number | undefined }) =>
    error.status === 429
      ? t`Too many sign-in attempts. Wait a minute and try again.`
      : step === "totp"
        ? t`That code did not work. Check it and try again.`
        : t`Sign-in failed. Check your email and password and try again.`

  const run = async (
    action: () => Promise<{
      error: { message?: string | undefined; status?: number | undefined } | null
    }>,
  ) => {
    setPending(true)
    setFailed(null)
    try {
      const result = await action()
      if (result.error) {
        setFailed(failureMessage(result.error))
        return false
      }
      return true
    } catch {
      setFailed(t`Cannot reach the server. Check your connection.`)
      return false
    } finally {
      setPending(false)
    }
  }

  const onCredentials = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    if (!fields.check(form)) return
    const nextEmail = formValue(form, "email")
    const nextPassword = formValue(form, "password")
    setPending(true)
    setFailed(null)
    try {
      const result = await authClient.signIn.email({ email: nextEmail, password: nextPassword })
      if (result.error) {
        setFailed(failureMessage(result.error))
        return
      }
      if (result.data && "twoFactorRedirect" in result.data && result.data.twoFactorRedirect) {
        setStep("totp")
        return
      }
      await finish()
    } catch {
      setFailed(t`Cannot reach the server. Check your connection.`)
    } finally {
      setPending(false)
    }
  }

  const onTotp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!fields.check(event.currentTarget)) return
    const code = formValue(event.currentTarget, "code")
    if (await run(() => authClient.twoFactor.verifyTotp({ code }))) await finish()
  }

  const [passkeyFailed, setPasskeyFailed] = useState<string | null>(null)
  const onPasskey = async () => {
    setPasskeyFailed(null)
    setPending(true)
    try {
      const result = await authClient.signIn.passkey()
      if (result?.error) {
        setPasskeyFailed(
          result.error.status === 429
            ? t`Too many sign-in attempts. Wait a minute and try again.`
            : t`Passkey sign-in did not finish. Try again, or use your password.`,
        )
        return
      }
      await finish()
    } catch {
      setPasskeyFailed(t`Cannot reach the server. Check your connection.`)
    } finally {
      setPending(false)
    }
  }

  if (step === "totp") {
    return (
      <AuthLayout
        title={t`Two-factor authentication`}
        description={t`Enter the 6-digit code from your authenticator app, or a backup code.`}
        footer={
          <button
            type="button"
            className={authLinkClass}
            onClick={() => {
              setStep("credentials")
              setFailed(null)
            }}
          >
            <Trans>Back to sign in</Trans>
          </button>
        }
      >
        <form className="space-y-4" noValidate onSubmit={(event) => void onTotp(event)}>
          <div className="space-y-2">
            <Label htmlFor="code">
              <Trans>Code</Trans>
            </Label>
            <Input
              id="code"
              name="code"
              inputMode="text"
              autoComplete="one-time-code"
              autoCapitalize="off"
              spellCheck={false}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the only field of this step, reached by submitting the previous one
              autoFocus
              required
              aria-invalid={codeError !== undefined || undefined}
              aria-describedby={codeError === undefined ? undefined : "code-error"}
              className="font-mono tracking-widest"
              onChange={() => fields.clear("code")}
            />
            {codeError !== undefined && (
              <p id="code-error" role="alert" className="text-sm text-danger">
                {codeError}
              </p>
            )}
          </div>
          <Button type="submit" size="lg" className="w-full" disabled={pending}>
            {pending ? t`Verifying…` : t`Verify`}
          </Button>
        </form>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      title={t`Sign in`}
      description={t`Sign in to your workspace.`}
      footer={
        // Kept in place while the status loads, so the link does not push the page when it appears.
        <span className={setup.data?.emailEnabled === true ? undefined : "invisible"}>
          <Link to="/forgot-password" className={authLinkClass}>
            <Trans>Forgot password?</Trans>
          </Link>
        </span>
      }
    >
      {leaving && (
        <output className="mb-4 block rounded-md bg-recessed p-2 text-sm">
          <Trans>
            You signed out while offline. Nothing of yours is kept in this browser, and your session
            ends as soon as the server can be reached.
          </Trans>
        </output>
      )}
      <form className="space-y-4" noValidate onSubmit={(event) => void onCredentials(event)}>
        <TextField
          name="email"
          type="email"
          label={t`Email`}
          autoComplete="username webauthn"
          autoCapitalize="off"
          spellCheck={false}
          required
          error={fields.errorFor("email")}
          aria-invalid={failed !== null || fields.errorFor("email") !== undefined || undefined}
          onChange={() => fields.clear("email")}
        />
        <div className="space-y-2">
          <Label htmlFor="password">
            <Trans>Password</Trans>
          </Label>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            aria-invalid={passwordError !== undefined || undefined}
            aria-describedby={passwordError === undefined ? undefined : "signin-error"}
            onChange={() => fields.clear("password")}
          />
          {passwordError !== undefined && (
            <p id="signin-error" role="alert" className="text-sm text-danger">
              {passwordError}
            </p>
          )}
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={pending}>
          {pending ? t`Signing in…` : t`Sign in`}
        </Button>
      </form>
      <div className="flex items-center gap-3 text-sm text-fg-muted" aria-hidden="true">
        <span className="h-px flex-1 bg-hairline" />
        <Trans>or</Trans>
        <span className="h-px flex-1 bg-hairline" />
      </div>
      <Button
        variant="outline"
        size="lg"
        className="w-full"
        disabled={pending}
        onClick={() => void onPasskey()}
      >
        <KeyRound aria-hidden="true" />
        <Trans>Sign in with a passkey</Trans>
      </Button>
      {passkeyFailed !== null && (
        <p role="alert" className="-mt-3 text-sm text-danger">
          {passkeyFailed}
        </p>
      )}
    </AuthLayout>
  )
}
