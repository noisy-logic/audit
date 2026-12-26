import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { Schema } from "effect"
import { useState, type FormEvent } from "react"
import { Button } from "@audit/ui/button.tsx"
import { CircleCheck } from "lucide-react"
import { AuthLayout, authLinkClass } from "../components/auth-layout.tsx"
import { TextField } from "../components/form.tsx"
import { authClient } from "../lib/auth.ts"
import { FIELD_LIMITS } from "@audit/web-core/forms"

/** Named as the translated messages name their placeholder. */
const MIN_PASSWORD_LENGTH = FIELD_LIMITS.passwordMin

export const Route = createFileRoute("/reset-password")({
  validateSearch: Schema.toStandardSchemaV1(
    Schema.Struct({ token: Schema.optionalKey(Schema.String) }),
  ),
  component: ResetPasswordPage,
})

/** Better Auth refused the reset; `code` says why, e.g. `INVALID_TOKEN`. */
class ResetFailed extends Error {
  constructor(readonly code: string | undefined) {
    super(code ?? "reset failed")
  }
}

/** Opened from a one-time link an admin created (or, with SMTP, from a reset email). */
function ResetPasswordPage() {
  const { t } = useLingui()
  const { token } = Route.useSearch()
  const [password, setPassword] = useState("")

  const reset = useMutation({
    mutationFn: async (newPassword: string) => {
      const result = await authClient.resetPassword({ newPassword, token: token ?? "" })
      if (result.error) throw new ResetFailed(result.error.code)
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    reset.mutate(password)
  }

  const backToSignIn = (
    <Link to="/login" className={authLinkClass}>
      <Trans>Back to sign in</Trans>
    </Link>
  )

  if (token === undefined) {
    return (
      <AuthLayout title={t`Reset password`} footer={backToSignIn}>
        <p className="text-fg-muted">
          <Trans>This link is incomplete. Ask an admin for a new password‑reset link.</Trans>
        </p>
      </AuthLayout>
    )
  }

  if (reset.isSuccess) {
    return (
      <AuthLayout title={t`Password changed`}>
        <p className="flex items-start gap-3 text-fg-muted">
          <CircleCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" />
          <Trans>Your password was changed. You can now sign in with it.</Trans>
        </p>
        <Button size="lg" className="w-full" render={<Link to="/login" />}>
          <Trans>Go to sign in</Trans>
        </Button>
      </AuthLayout>
    )
  }

  // A rejected token is the link's fault; anything else is about the password.
  const failure = reset.error instanceof ResetFailed ? reset.error : undefined
  const linkExpired = failure?.code === "INVALID_TOKEN"
  const passwordError =
    reset.isError && !linkExpired
      ? failure === undefined
        ? t`Cannot reach the server. Check your connection.`
        : t`Choose another password: at least 10 characters, not one found in known breaches.`
      : undefined

  return (
    <AuthLayout
      title={t`Reset password`}
      description={t`Choose a new password for your account.`}
      footer={backToSignIn}
    >
      <form className="space-y-4" onSubmit={onSubmit}>
        <TextField
          name="password"
          type="password"
          label={t`New password`}
          autoComplete="new-password"
          required
          minLength={MIN_PASSWORD_LENGTH}
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
          hint={<Trans>At least 10 characters.</Trans>}
          error={passwordError}
        />
        {linkExpired && (
          <p role="alert" className="text-sm text-danger">
            <Trans>This reset link has expired or was already used. Ask for a new one.</Trans>
          </p>
        )}
        <Button type="submit" size="lg" className="w-full" disabled={reset.isPending}>
          {reset.isPending ? t`Changing…` : t`Change password`}
        </Button>
      </form>
    </AuthLayout>
  )
}
