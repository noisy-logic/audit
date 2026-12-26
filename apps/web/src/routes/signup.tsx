import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import type { FormEvent } from "react"
import { Button } from "@audit/ui/button.tsx"
import { AuthLayout, authLinkClass } from "../components/auth-layout.tsx"
import { ErrorMessage } from "../components/feedback.tsx"
import { formValue, TextField } from "../components/form.tsx"
import { callApi } from "@audit/web-core/api"
import { setupStatusQuery } from "@audit/web-core/queries"
import { errorKind, validationField } from "@audit/web-core/errors"
import { FIELD_LIMITS } from "@audit/web-core/forms"

export const Route = createFileRoute("/signup")({
  component: SignupPage,
})

type SignupInput = { readonly name: string; readonly email: string }

/**
 * Public self sign-up, outside `_app`: works signed out. The workspace sign-up policy decides
 * whether the server accepts the request; a closed policy answers `Forbidden`. An accepted request
 * either mails an invite link to the address or waits for an administrator; it never signs in.
 */
function SignupPage() {
  const { t } = useLingui()
  const setup = useQuery(setupStatusQuery)

  const signup = useMutation({
    mutationFn: (input: SignupInput) => callApi((api) => api.signup.signup({ payload: input })),
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    signup.mutate({
      name: formValue(form, "name"),
      email: formValue(form, "email"),
    })
  }

  const backToSignIn = (
    <Link to="/login" className={authLinkClass}>
      <Trans>Back to sign in</Trans>
    </Link>
  )

  // Closed for everyone: said before anyone fills in the form.
  if (setup.data?.signupOpen === false) {
    return (
      <AuthLayout
        title={t`Sign-up is closed`}
        description={t`This workspace is not accepting new accounts right now. Ask an administrator for an invite.`}
        footer={backToSignIn}
      />
    )
  }

  if (signup.error !== null && errorKind(signup.error) === "forbidden") {
    return (
      <AuthLayout
        title={t`Sign-up is closed`}
        description={t`This workspace is not accepting new accounts right now. Ask an administrator for an invite.`}
        footer={backToSignIn}
      >
        <Button variant="outline" className="w-full" onClick={() => signup.reset()}>
          <Trans>Try another email</Trans>
        </Button>
      </AuthLayout>
    )
  }

  if (signup.isSuccess) {
    return signup.data.delivery === "email" ? (
      <AuthLayout
        title={t`Check your email`}
        description={t`If this address can sign up, we sent it an invite link. Open it to choose your password.`}
        footer={backToSignIn}
      >
        <p className="text-fg-muted">
          <Trans>The link works once. Ask again here if it does not arrive.</Trans>
        </p>
      </AuthLayout>
    ) : (
      <AuthLayout
        title={t`Request received`}
        description={t`An administrator reviews new requests. Once approved, you receive an invite link to choose your password.`}
        footer={backToSignIn}
      >
        <p className="text-fg-muted">
          <Trans>You cannot sign in until then.</Trans>
        </p>
      </AuthLayout>
    )
  }

  const emailInvalid = signup.error !== null && validationField(signup.error) === "email"

  return (
    <AuthLayout
      title={t`Create account`}
      description={t`Sign up to join this workspace.`}
      footer={
        <Link to="/login" className={authLinkClass}>
          <Trans>Already have an account? Sign in</Trans>
        </Link>
      }
    >
      <form className="space-y-4" onSubmit={onSubmit}>
        <TextField
          name="name"
          label={t`Your name (optional)`}
          autoComplete="name"
          maxLength={FIELD_LIMITS.personName}
        />
        <TextField
          name="email"
          type="email"
          label={t`Email`}
          autoComplete="email"
          autoCapitalize="off"
          spellCheck={false}
          required
          error={emailInvalid ? t`Enter a valid email address.` : undefined}
        />
        {signup.error !== null && !emailInvalid && <ErrorMessage error={signup.error} />}
        <Button type="submit" size="lg" className="w-full" disabled={signup.isPending}>
          {signup.isPending ? t`Sending…` : t`Create account`}
        </Button>
      </form>
    </AuthLayout>
  )
}
