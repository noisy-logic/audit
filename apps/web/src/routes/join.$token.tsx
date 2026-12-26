import { useLingui, Trans } from "@lingui/react/macro"
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query"
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import type { FormEvent } from "react"
import { Button } from "@audit/ui/button.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { CircleAlert } from "lucide-react"
import { AuthLayout, authLinkClass } from "../components/auth-layout.tsx"
import { ErrorMessage } from "../components/feedback.tsx"
import { formValue, TextField } from "../components/form.tsx"
import { callApi } from "@audit/web-core/api"
import { authClient } from "../lib/auth.ts"
import { validationField } from "@audit/web-core/errors"
import { invitePreviewQuery } from "@audit/web-core/queries"
import { FIELD_LIMITS } from "@audit/web-core/forms"

export const Route = createFileRoute("/join/$token")({
  component: JoinPage,
})

function JoinPage() {
  const { t } = useLingui()
  const { token } = Route.useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const preview = useQuery(invitePreviewQuery(token))

  const accept = useMutation({
    mutationFn: async (input: { name: string; email: string; password: string }) => {
      await callApi((api) =>
        api.join.accept({ payload: { token, name: input.name, password: input.password } }),
      )
      const result = await authClient.signIn.email({
        email: input.email,
        password: input.password,
      })
      if (result.error) throw new Error(result.error.message ?? "sign-in failed")
    },
    onSuccess: async () => {
      // Whatever is cached belongs to the session before this one, possibly another person's.
      queryClient.removeQueries()
      await navigate({ to: "/" })
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    accept.mutate({
      name: formValue(form, "name"),
      email: formValue(form, "email"),
      password: formValue(form, "password"),
    })
  }

  if (preview.isPending) {
    // The same shape as the form, so nothing moves when the invite loads.
    return (
      <AuthLayout title={t`Join workspace`} description={t`Checking your invite…`}>
        <div className="space-y-4" aria-busy="true">
          {[0, 1, 2].map((index) => (
            <div key={index} className="space-y-2">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-(--control-md) w-full max-md:h-11" />
            </div>
          ))}
          <Skeleton className="h-(--control-lg) w-full max-md:h-11" />
        </div>
      </AuthLayout>
    )
  }

  if (preview.isError) {
    return (
      <AuthLayout
        title={t`Invite unavailable`}
        footer={
          <Link to="/login" className={authLinkClass}>
            <Trans>Go to sign in</Trans>
          </Link>
        }
      >
        <div
          role="alert"
          className="flex items-start gap-3 rounded-md border border-danger/40 bg-danger/5 p-3"
        >
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-danger" />
          <Trans>
            This invite has expired or was already used. Ask the person who invited you for a new
            one.
          </Trans>
        </div>
      </AuthLayout>
    )
  }

  const invite = preview.data
  const field = accept.error === null ? undefined : validationField(accept.error)

  return (
    <AuthLayout
      workspaceName={invite.workspaceName}
      title={t`Join ${invite.workspaceName}`}
      description={t`Create your account to join the workspace.`}
      footer={
        <Link to="/login" className={authLinkClass}>
          <Trans>Already have an account? Sign in</Trans>
        </Link>
      }
    >
      <form className="space-y-4" onSubmit={onSubmit}>
        <TextField
          name="email"
          type="email"
          label={t`Email`}
          autoComplete="username"
          required
          defaultValue={invite.email}
          readOnly
          hint={<Trans>The invite is for this address.</Trans>}
        />
        <TextField
          name="name"
          label={t`Your name`}
          autoComplete="name"
          required
          maxLength={FIELD_LIMITS.personName}
          error={field === "name" ? t`Enter your name, up to 120 characters.` : undefined}
        />
        <TextField
          name="password"
          type="password"
          label={t`Password`}
          autoComplete="new-password"
          required
          minLength={FIELD_LIMITS.passwordMin}
          hint={<Trans>At least 10 characters.</Trans>}
          error={
            field === "password"
              ? t`Choose another password: at least 10 characters, not one found in known breaches.`
              : undefined
          }
        />
        {accept.error !== null && field !== "name" && field !== "password" && (
          <ErrorMessage error={accept.error} />
        )}
        <Button type="submit" size="lg" className="w-full" disabled={accept.isPending}>
          {accept.isPending ? t`Creating your account…` : t`Create account and join`}
        </Button>
      </form>
    </AuthLayout>
  )
}
