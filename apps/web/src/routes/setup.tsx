import { useLingui, Trans } from "@lingui/react/macro"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router"
import type { FormEvent } from "react"
import { Button } from "@audit/ui/button.tsx"
import { AuthLayout } from "../components/auth-layout.tsx"
import { ErrorMessage } from "../components/feedback.tsx"
import { formValue, TextField } from "../components/form.tsx"
import { authClient } from "../lib/auth.ts"
import { callApi } from "@audit/web-core/api"
import { errorKind, validationField } from "@audit/web-core/errors"
import { setupStatusQuery } from "@audit/web-core/queries"
import { FIELD_LIMITS } from "@audit/web-core/forms"

export const Route = createFileRoute("/setup")({
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.fetchQuery(setupStatusQuery).catch(() => null)
    if (status?.needsSetup === false) throw redirect({ to: "/login" })
  },
  component: SetupPage,
})

interface SetupForm {
  readonly token: string
  readonly workspaceName: string
  readonly name: string
  readonly email: string
  readonly password: string
}

const FIELDS = ["token", "workspaceName", "name", "email", "password"] as const

function SetupPage() {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const setup = useMutation({
    mutationFn: async (input: SetupForm) => {
      await callApi((api) => api.setup.complete({ payload: input }))
      const result = await authClient.signIn.email({
        email: input.email,
        password: input.password,
      })
      if (result.error) throw new Error(result.error.message ?? "sign-in failed")
    },
    onSuccess: async () => {
      queryClient.removeQueries()
      await navigate({ to: "/" })
    },
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    setup.mutate({
      token: formValue(form, "token"),
      workspaceName: formValue(form, "workspaceName"),
      name: formValue(form, "name"),
      email: formValue(form, "email"),
      password: formValue(form, "password"),
    })
  }

  // A refused token is the token's fault; a validation error names its field.
  const field =
    setup.error === null
      ? undefined
      : errorKind(setup.error) === "forbidden"
        ? "token"
        : FIELDS.find((name) => name === validationField(setup.error))
  const fieldError = (name: (typeof FIELDS)[number]) => {
    if (field !== name) return undefined
    switch (name) {
      case "token":
        return t`That setup token is not valid. Copy it again from the server log.`
      case "workspaceName":
        return t`Enter a workspace name of up to 80 characters.`
      case "name":
        return t`Enter your name, up to 120 characters.`
      case "email":
        return t`Enter a valid email address.`
      case "password":
        return t`Use at least 10 characters.`
    }
  }

  return (
    <AuthLayout
      title={t`Set up your workspace`}
      description={t`Use the setup token printed by the server when it first started.`}
    >
      <form className="space-y-4" onSubmit={onSubmit}>
        <TextField
          name="token"
          label={t`Setup token`}
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          required
          defaultValue={new URLSearchParams(window.location.search).get("token") ?? ""}
          error={fieldError("token")}
        />
        <TextField
          name="workspaceName"
          label={t`Workspace name`}
          autoComplete="organization"
          required
          maxLength={FIELD_LIMITS.workspaceName}
          error={fieldError("workspaceName")}
        />
        <TextField
          name="name"
          label={t`Your name`}
          autoComplete="name"
          required
          maxLength={FIELD_LIMITS.personName}
          error={fieldError("name")}
        />
        <TextField
          name="email"
          type="email"
          label={t`Email`}
          autoComplete="email"
          autoCapitalize="off"
          spellCheck={false}
          required
          error={fieldError("email")}
        />
        <TextField
          name="password"
          type="password"
          label={t`Password`}
          autoComplete="new-password"
          required
          minLength={FIELD_LIMITS.passwordMin}
          hint={<Trans>At least 10 characters.</Trans>}
          error={fieldError("password")}
        />
        {setup.error !== null && field === undefined && <ErrorMessage error={setup.error} />}
        <Button type="submit" size="lg" className="w-full" disabled={setup.isPending}>
          {setup.isPending ? t`Creating…` : t`Create workspace`}
        </Button>
      </form>
    </AuthLayout>
  )
}
