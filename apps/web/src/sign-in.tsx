/**
 * Sign-in, first-run setup and joining by invite, as plain forms on today's sign-in API (Better
 * Auth's `/api/auth/*`). They are kept in this one file on purpose: the sign-in contract is being
 * replaced, and its final pages arrive with it.
 */
import { Banner } from "@audit/kit/banner"
import { Button } from "@audit/kit/button"
import { Field, Input } from "@audit/kit/field"
import { layer } from "@audit/kit/recipes.ts"
import { callApi } from "@audit/web-core/api"
import { subscribeOnline } from "@audit/web-core/connection"
import { errorKind, validationField } from "@audit/web-core/errors"
import { FIELD_LIMITS } from "@audit/web-core/forms"
import { invitePreviewQuery, sessionQuery, setupStatusQuery } from "@audit/web-core/queries"
import { clearPendingSignOut, pendingSignOut } from "@audit/web-core/sign-out"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import { createSignal, onCleanup, onMount, Show, type JSX } from "solid-js"
import { usePageTitle } from "./shell/page-title.ts"

/** The centred column every signed-out page uses: mark, title, one sentence, the form. */
const AuthLayout = (props: {
  title: string
  description: JSX.Element
  children: JSX.Element
  footer?: JSX.Element
}) => {
  usePageTitle(() => props.title)
  return (
    <main
      id="main"
      tabIndex={-1}
      class="flex min-h-dvh flex-col items-center bg-surface px-4 pt-[12vh] pb-12 outline-none"
    >
      <div class="flex w-full max-w-sm flex-col gap-6">
        <div class="flex flex-col gap-1.5">
          <img src="/icon.svg" alt="" width="32" height="32" class="mb-4 size-8" />
          <h1 class="text-2xl font-semibold text-fg-strong" data-route-focus="" tabIndex={-1}>
            {props.title}
          </h1>
          <p class="text-base text-fg-subtle">{props.description}</p>
        </div>
        <div class={`${layer.tray} p-1.5`}>
          <div class={`${layer.panel} p-5`}>{props.children}</div>
        </div>
        <Show when={props.footer}>
          <div class="text-center text-sm text-fg-subtle">{props.footer}</div>
        </Show>
      </div>
    </main>
  )
}

const text = (form: HTMLFormElement, name: string) => {
  const value = new FormData(form).get(name)
  return typeof value === "string" ? value.trim() : ""
}

/** The sentence for a refused or failed sign-in request. */
const signInFailure = (status: number | undefined) =>
  status === undefined
    ? t`Cannot reach the server. Check your connection.`
    : status === 429
      ? t`Too many sign-in attempts. Wait a minute and try again.`
      : t`Sign-in failed. Check your email and password and try again.`

/** Better Auth's endpoints answer JSON; a failed request has no status. */
const post = async (path: string, body: object) => {
  try {
    const response = await fetch(`/api/auth/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    })
    const data: unknown = await response.json().catch(() => null)
    return { status: response.status, ok: response.ok, data }
  } catch {
    return { status: undefined, ok: false, data: null }
  }
}

const needsSecondFactor = (data: unknown) =>
  typeof data === "object" &&
  data !== null &&
  "twoFactorRedirect" in data &&
  data.twoFactorRedirect === true

/**
 * After a sign-in: whatever is cached belongs to the session before, possibly another person's,
 * and a sign-out pending from an offline moment is replaced by this session.
 */
const useFinish = () => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return async (to: string) => {
    clearPendingSignOut()
    queryClient.removeQueries()
    await navigate({ href: to })
  }
}

/** Only paths inside the app, never another site, are followed after signing in. */
const safeRedirect = (target: string | undefined) =>
  target !== undefined && target.startsWith("/") && !target.startsWith("//") ? target : "/"

export const SignInPage = (props: { redirect?: string }) => {
  const finish = useFinish()
  const queryClient = useQueryClient()
  const status = useQuery(() => setupStatusQuery)
  const [step, setStep] = createSignal<"credentials" | "code">("credentials")
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal<string>()
  // Signed out while offline: the server's session still runs until it hears of it.
  const [leaving, setLeaving] = createSignal(pendingSignOut() !== null)
  onMount(() => {
    const retry = () => {
      void queryClient
        .fetchQuery({ ...sessionQuery, staleTime: 0 })
        .catch(() => null)
        .then(() => setLeaving(pendingSignOut() !== null))
    }
    onCleanup(subscribeOnline(retry))
  })

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const form = event.currentTarget as HTMLFormElement
    setPending(true)
    setFailed(undefined)
    const result =
      step() === "credentials"
        ? await post("sign-in/email", {
            email: text(form, "email"),
            password: text(form, "password"),
          })
        : await post("two-factor/verify-totp", { code: text(form, "code") })
    setPending(false)
    if (!result.ok) {
      setFailed(
        step() === "code" && result.status !== undefined && result.status !== 429
          ? t`That code did not work. Check it and try again.`
          : signInFailure(result.status),
      )
      return
    }
    if (step() === "credentials" && needsSecondFactor(result.data)) {
      setStep("code")
      return
    }
    await finish(safeRedirect(props.redirect))
  }

  return (
    <AuthLayout
      title={step() === "code" ? t`Two-factor authentication` : t`Sign in`}
      description={
        step() === "code"
          ? t`Enter the 6-digit code from your authenticator app, or a backup code.`
          : (status.data?.workspaceName ?? t`Sign in to your workspace.`)
      }
    >
      <form class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Show when={leaving()}>
          <Banner tone="warning">
            {t`You signed out while offline. The session ends as soon as the server can be reached.`}
          </Banner>
        </Show>
        <Show
          when={step() === "credentials"}
          fallback={
            <Field label={t`Code`} error={failed()}>
              <Input
                name="code"
                inputMode="text"
                autocomplete="one-time-code"
                autocapitalize="off"
                spellcheck={false}
                required
                class="font-mono tracking-widest"
              />
            </Field>
          }
        >
          <Field label={t`Email`}>
            <Input name="email" type="email" autocomplete="username" required />
          </Field>
          <Field label={t`Password`} error={failed()}>
            <Input name="password" type="password" autocomplete="current-password" required />
          </Field>
        </Show>
        <Button type="submit" variant="primary" size="lg" loading={pending()} class="w-full">
          {step() === "code" ? t`Verify` : t`Sign in`}
        </Button>
      </form>
    </AuthLayout>
  )
}

/** The field a refused setup or join points at, from the server's answer. */
const fieldOf = (error: unknown) =>
  errorKind(error) === "forbidden" ? "token" : (validationField(error) ?? "form")

export const SetupPage = (props: { token?: string }) => {
  const finish = useFinish()
  const [pending, setPending] = createSignal(false)
  const [failure, setFailure] = createSignal<{ field: string; message: string }>()
  const errorFor = (field: string) => (failure()?.field === field ? failure()?.message : undefined)

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const form = event.currentTarget as HTMLFormElement
    const input = {
      token: text(form, "token"),
      workspaceName: text(form, "workspaceName"),
      name: text(form, "name"),
      email: text(form, "email"),
      password: String(new FormData(form).get("password") ?? ""),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }
    setPending(true)
    setFailure(undefined)
    try {
      await callApi((api) => api.setup.complete({ payload: input }))
    } catch (error) {
      setPending(false)
      const field = fieldOf(error)
      setFailure({
        field,
        message:
          field === "token"
            ? t`That setup token is not valid. Copy it again from the server log.`
            : errorKind(error) === "conflict"
              ? t`This workspace is already set up. Sign in instead.`
              : errorKind(error) === "network"
                ? t`Cannot reach the server. Check your connection.`
                : t`Check this field and try again.`,
      })
      return
    }
    const signedIn = await post("sign-in/email", { email: input.email, password: input.password })
    setPending(false)
    await finish(signedIn.ok ? "/" : "/login")
  }

  return (
    <AuthLayout
      title={t`Create your workspace`}
      description={t`Use the setup token printed by the server when it first started.`}
    >
      <form class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Field label={t`Setup token`} error={errorFor("token")}>
          <Input
            name="token"
            value={props.token ?? ""}
            autocomplete="off"
            spellcheck={false}
            required
            class="font-mono"
          />
        </Field>
        <Field label={t`Workspace name`} error={errorFor("workspaceName")}>
          <Input name="workspaceName" maxLength={FIELD_LIMITS.workspaceName} required />
        </Field>
        <Field label={t`Your name`} error={errorFor("name")}>
          <Input name="name" autocomplete="name" maxLength={FIELD_LIMITS.personName} required />
        </Field>
        <Field label={t`Email`} error={errorFor("email")}>
          <Input name="email" type="email" autocomplete="email" required />
        </Field>
        <PasswordField error={errorFor("password")} />
        <Show when={failure()?.field === "form"}>
          <p class="text-sm text-danger" role="alert">
            {failure()?.message}
          </p>
        </Show>
        <Button type="submit" variant="primary" size="lg" loading={pending()} class="w-full">
          {t`Create workspace`}
        </Button>
      </form>
    </AuthLayout>
  )
}

const PasswordField = (props: { error?: string }) => {
  const minimum = FIELD_LIMITS.passwordMin
  return (
    <Field label={t`Password`} help={t`At least ${minimum} characters.`} error={props.error}>
      <Input
        name="password"
        type="password"
        autocomplete="new-password"
        minLength={FIELD_LIMITS.passwordMin}
        required
      />
    </Field>
  )
}

export const JoinPage = (props: { token: string }) => {
  const finish = useFinish()
  const preview = useQuery(() => invitePreviewQuery(props.token))
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal<string>()

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const form = event.currentTarget as HTMLFormElement
    const password = String(new FormData(form).get("password") ?? "")
    setPending(true)
    setFailed(undefined)
    try {
      await callApi((api) =>
        api.join.accept({ payload: { token: props.token, name: text(form, "name"), password } }),
      )
    } catch (error) {
      setPending(false)
      setFailed(
        errorKind(error) === "notFound"
          ? t`This invite has expired or was already used. Ask for a new one.`
          : errorKind(error) === "rateLimited"
            ? t`Too many attempts. Wait a minute and try again.`
            : t`Could not join. Check the fields and try again.`,
      )
      return
    }
    const email = preview.data?.email ?? ""
    const signedIn = await post("sign-in/email", { email, password })
    setPending(false)
    await finish(signedIn.ok ? "/" : "/login")
  }

  return (
    <AuthLayout
      title={preview.data ? t`Join ${preview.data.workspaceName}` : t`Join the workspace`}
      description={
        <Show
          when={!preview.isError}
          fallback={t`This invite has expired or was already used. Ask for a new one.`}
        >
          {preview.data ? t`You are invited as ${preview.data.email}.` : t`Checking the invite…`}
        </Show>
      }
    >
      <form class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Field label={t`Your name`}>
          <Input name="name" autocomplete="name" maxLength={FIELD_LIMITS.personName} required />
        </Field>
        <PasswordField error={failed()} />
        <Button
          type="submit"
          variant="primary"
          size="lg"
          loading={pending()}
          disabled={!preview.isSuccess}
          class="w-full"
        >
          {t`Join workspace`}
        </Button>
      </form>
    </AuthLayout>
  )
}
