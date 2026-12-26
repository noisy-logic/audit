import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import type { FormEvent } from "react"
import { Button } from "@audit/ui/button.tsx"
import { MailCheck } from "lucide-react"
import { AuthLayout, authLinkClass } from "../components/auth-layout.tsx"
import { ErrorMessage } from "../components/feedback.tsx"
import { formValue, TextField } from "../components/form.tsx"
import { authClient } from "../lib/auth.ts"
import { setupStatusQuery } from "@audit/web-core/queries"

export const Route = createFileRoute("/forgot-password")({
  component: ForgotPasswordPage,
})

/** Sends a reset email. The reply is the same whether or not the address has an account. */
function ForgotPasswordPage() {
  const { t } = useLingui()
  const setup = useQuery(setupStatusQuery)

  const request = useMutation({
    mutationFn: async (email: string) => {
      const result = await authClient.requestPasswordReset({
        email,
        redirectTo: "/reset-password",
      })
      if (result.error) throw new Error(result.error.message ?? "request failed")
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    request.mutate(formValue(event.currentTarget, "email"))
  }

  const backToSignIn = (
    <Link to="/login" className={authLinkClass}>
      <Trans>Back to sign in</Trans>
    </Link>
  )

  // Without email nothing could be sent: say so instead of promising a link.
  if (setup.data?.emailEnabled === false) {
    return (
      <AuthLayout
        title={t`Password reset by email is off`}
        description={t`This workspace cannot send email. Ask an administrator to reset your password.`}
        footer={backToSignIn}
      />
    )
  }

  if (request.isSuccess) {
    return (
      <AuthLayout title={t`Check your email`} footer={backToSignIn}>
        <p className="flex items-start gap-3 text-fg-muted">
          <MailCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" />
          <Trans>
            If an account exists for {request.variables}, a password-reset link is on its way. The
            link expires soon.
          </Trans>
        </p>
        <Button variant="outline" className="w-full" onClick={() => request.reset()}>
          <Trans>Use another email</Trans>
        </Button>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      title={t`Forgot password`}
      description={t`Enter your email and we will send you a reset link.`}
      footer={backToSignIn}
    >
      <form className="space-y-4" onSubmit={onSubmit}>
        <TextField
          name="email"
          type="email"
          label={t`Email`}
          autoComplete="username"
          autoCapitalize="off"
          spellCheck={false}
          required
        />
        {request.error !== null && <ErrorMessage error={request.error} />}
        <Button type="submit" size="lg" className="w-full" disabled={request.isPending}>
          {request.isPending ? t`Sending…` : t`Send reset link`}
        </Button>
      </form>
    </AuthLayout>
  )
}
