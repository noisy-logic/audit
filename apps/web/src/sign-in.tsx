/**
 * The pages people see before they are signed in: sign in (as the active provider describes it,
 * through web-core's `createSignInFlow`), the second step, forgotten and new passwords, first-run
 * setup and joining by invite. One narrow column at the same height on every page, under the
 * workspace's name and mark, so nothing moves from page to page or when an error shows.
 */
import type { ComponentId } from "@audit/domain/components/manifest"
import { SetupComponentOffer } from "./store/setup-offer.tsx"
import type { SecondFactorMethod, SignInMethod } from "@audit/domain/auth/schema"
import { Banner } from "@audit/kit/banner"
import { Button, LinkButton } from "@audit/kit/button"
import { Checkbox } from "@audit/kit/choice"
import { Field, FieldError, Input } from "@audit/kit/field"
import { cx, iconButton, layer, link } from "@audit/kit/recipes.ts"
import { Spinner } from "@audit/kit/spinner"
import { callApi } from "@audit/web-core/api"
import { deviceZone } from "@audit/web-core/time"
import { subscribeOnline } from "@audit/web-core/connection"
import { errorKind, validationField } from "@audit/web-core/errors"
import { localized } from "@audit/web-core/extensions/text"
import { FIELD_LIMITS } from "@audit/web-core/forms"
import { i18n } from "@audit/web-core/i18n"
import { invitePreviewQuery, sessionQuery, setupStatusQuery } from "@audit/web-core/queries"
import {
  createSignInFlow,
  liveSignInDeps,
  type SignInProblem,
  type SignInState,
} from "@audit/web-core/sign-in-flow"
import { clearPendingSignOut, pendingSignOut } from "@audit/web-core/sign-out"
import { applyAccent } from "@audit/kit/accent.ts"
import { plural, t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import Eye from "lucide-solid/icons/eye"
import EyeOff from "lucide-solid/icons/eye-off"
import KeyRound from "lucide-solid/icons/key-round"
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
  type ComponentProps,
  type JSX,
} from "solid-js"
import { usePageTitle } from "./shell/page-title.ts"
import { WorkspaceMark } from "./shell/workspace-mark.tsx"

/** The column every signed-out page uses: mark, workspace, title, one sentence, the form. */
const AuthLayout = (props: {
  title: string
  description?: JSX.Element
  /** The form; a page that only says something (sign-up closed) has none. */
  children?: JSX.Element
  footer?: JSX.Element
}) => {
  const status = useQuery(() => setupStatusQuery)
  createEffect(() => applyAccent(setupOf(status)?.accentColor ?? undefined))
  usePageTitle(() => props.title)
  return (
    <main
      id="main"
      tabIndex={-1}
      class="min-h-dvh bg-surface px-4 pt-16 pb-10 outline-none sm:pt-24"
    >
      <div class="mx-auto flex w-full max-w-auth flex-col gap-6">
        <header class="flex flex-col items-center gap-3 text-center">
          <WorkspaceMark class="size-10" logoFileId={setupOf(status)?.logoFileId} />
          <Show when={setupOf(status)?.workspaceName}>
            {(name) => <p class="text-base font-medium text-fg-subtle">{name()}</p>}
          </Show>
          <h1
            class="text-2xl font-semibold text-balance text-fg-strong outline-none"
            data-route-focus=""
            tabIndex={-1}
          >
            {props.title}
          </h1>
          <Show when={props.description}>
            <p class="text-base text-fg-subtle text-balance">{props.description}</p>
          </Show>
        </header>
        <Show when={props.children}>
          <div data-slot="card" class={cx(layer.panel, "flex flex-col gap-4 p-5")}>
            {props.children}
          </div>
        </Show>
        <Show when={props.footer}>
          <div class="flex flex-col items-center gap-1 text-center text-sm text-balance text-fg-subtle">
            {props.footer}
          </div>
        </Show>
      </div>
    </main>
  )
}

/**
 * The setup status once it is in. Reading `data` while it is on its way suspends the page: back
 * online after a failed read, the whole page went blank for a moment, notices included.
 */
const setupOf = <T,>(status: { readonly isSuccess: boolean; readonly data: T | undefined }) =>
  status.isSuccess ? status.data : undefined

/** After signing in, a full load: nothing of the signed-out page or a previous person stays. */
const enter = (to: string) => {
  clearPendingSignOut()
  window.location.assign(to)
}

/** Only paths inside the app are followed after signing in, never another site. */
const safeRedirect = (target: string | undefined) =>
  target !== undefined && target.startsWith("/") && !target.startsWith("//") ? target : "/"

/** Why a redirect came back without signing in (`/sign-in?error=…`), in the reader's words. */
const redirectText = (reason: string): string => {
  switch (reason) {
    case "expired":
    case "changed":
    case "switched":
      return t`The sign-in took too long, or its settings changed meanwhile. Start again.`
    case "browser":
    case "session":
      return t`The sign-in was started in another browser or tab. Start again here.`
    case "needs_admin":
      return t`That account is not linked to anyone in this workspace yet. Ask an administrator to add you.`
    case "deactivated":
    case "revoked":
      return t`This account cannot sign in here. Ask an administrator.`
    case "recovery":
      return t`That recovery link has expired or was used already. Run audit auth recover on the server for a new one.`
    default:
      return t`The sign-in was not accepted. Try again, or use another account there.`
  }
}

/** Why the last attempt did not sign in; `code`: it was the second step's code. */
const problemText = (problem: SignInProblem, code = false): string => {
  switch (problem._tag) {
    case "Refused":
      return code
        ? t`That code did not work. Check it and try again.`
        : t`Those details did not work. Check them and try again.`
    case "RateLimited": {
      const seconds = problem.retryAfterSeconds
      return plural(seconds, {
        one: "Too many attempts. Try again in # second.",
        other: "Too many attempts. Try again in # seconds.",
      })
    }
    case "Redirect":
      return redirectText(problem.reason)
    case "Network":
      return t`Cannot reach the server. Check your connection.`
  }
}

const fieldLabel = (kind: "email" | "password" | "text") =>
  kind === "email" ? t`Email` : kind === "password" ? t`Password` : t`Username`

/**
 * Where focus goes when the page moves to another step or an answer comes back: the step's first
 * field marked `data-step-focus`, else its heading. The button that was pressed is gone or
 * disabled by then, and focus must not fall back to the page.
 */
const focusStep = () => {
  const main = document.getElementById("main")
  const target =
    main?.querySelector<HTMLElement>("[data-step-focus]") ??
    main?.querySelector<HTMLElement>("[data-route-focus]")
  if (target === null || target === undefined) return
  target.focus()
  if (target instanceof HTMLInputElement) target.select()
}

export const SignInPage = (props: { redirect?: string; error?: string; continuing?: boolean }) => {
  const queryClient = useQueryClient()
  const status = useQuery(() => setupStatusQuery)
  const [state, setState] = createSignal<SignInState>({ _tag: "Loading" })
  const flow = createSignInFlow(liveSignInDeps(), setState)
  onMount(() => void flow.start(props.error, props.continuing))
  createEffect(() => {
    const current = state()
    if (current._tag === "SignedIn") enter(safeRedirect(current.returnTo ?? props.redirect))
  })
  /** The address typed in the first step, there again when the person comes back to it. */
  const [email, setEmail] = createSignal("")

  // A new step, or an answer to the last one (the button pressed was disabled meanwhile): focus
  // goes to what to do next. The first load keeps the browser's own focus.
  const step = createMemo(() => {
    const current = state()
    return "busy" in current ? `${current._tag}:${String(current.busy)}` : current._tag
  })
  createEffect(
    on(
      step,
      (next, previous) => {
        if (previous === undefined || previous === "Loading" || next.endsWith(":true")) return
        queueMicrotask(focusStep)
      },
      { defer: true },
    ),
  )

  // Signed out while offline: the server's session still runs until it hears of it.
  const [leaving, setLeaving] = createSignal(pendingSignOut() !== null)
  onMount(() => {
    const retry = () => {
      // Opened offline, the page could not read how to sign in: it reads it now.
      if (state()._tag === "Loading") void flow.start(props.error, props.continuing)
      void queryClient
        .fetchQuery({ ...sessionQuery, staleTime: 0 })
        .catch(() => null)
        .then(() => setLeaving(pendingSignOut() !== null))
    }
    onCleanup(subscribeOnline(retry))
  })

  return (
    <Switch>
      <Match when={state()._tag === "Unavailable"}>
        <AuthLayout
          title={t`Sign-in is unavailable`}
          description={t`The sign-in service is not answering. Where you are signed in already, you stay signed in.`}
        >
          <Button variant="primary" size="lg" class="w-full" onClick={() => void flow.start()}>
            {t`Try again`}
          </Button>
        </AuthLayout>
      </Match>
      <Match when={state()._tag === "Recovery"}>
        <AuthLayout
          title={t`The server is in recovery mode`}
          description={t`Only the owner can sign in, with the one-time link the server prints for them.`}
        >
          <p class="text-base text-fg">
            {t`On the server, run`}{" "}
            <code class="rounded-sm bg-tint px-1 font-mono">audit auth recover</code>{" "}
            {t`and open the link it prints within 15 minutes.`}
          </p>
        </AuthLayout>
      </Match>
      <Match when={state()._tag === "SecondStep" && state()}>
        {(current) => (
          <SecondStep
            state={current() as Extract<SignInState, { _tag: "SecondStep" }>}
            onSubmit={(method, code, trust) => void flow.secondFactor(method, code, trust)}
            onBack={flow.back}
          />
        )}
      </Match>
      <Match when={state()._tag === "Continue" && state()}>
        {(current) => (
          <ContinueAs
            state={current() as Extract<SignInState, { _tag: "Continue" }>}
            onContinue={() => void flow.continueAs()}
            onDecline={() => void flow.decline()}
          />
        )}
      </Match>
      <Match when={true}>
        <AuthLayout
          title={t`Sign in`}
          description={state()._tag === "Redirecting" ? t`Taking you to sign in…` : undefined}
          footer={
            <Show when={state()._tag === "Choose"}>
              <Show
                when={setupOf(status)?.signupOpen}
                fallback={
                  <span>{t`New here? Ask someone in the workspace for an invite link.`}</span>
                }
              >
                <span>
                  {t`New here?`}{" "}
                  <a href="/signup" class={cx(link, "font-normal")}>
                    {t`Create an account`}
                  </a>
                </span>
              </Show>
            </Show>
          }
        >
          <Show when={leaving()}>
            {/* A status, not an alert: nothing went wrong, the session just ends later. */}
            <Banner tone="info">
              {t`You signed out while offline. The session ends as soon as the server can be reached.`}
            </Banner>
          </Show>
          <Show
            when={
              state()._tag === "Choose" && (state() as Extract<SignInState, { _tag: "Choose" }>)
            }
            fallback={
              <div class="flex h-36 items-center justify-center text-fg-subtle" aria-busy="true">
                <Spinner size={20} />
              </div>
            }
          >
            {(choose) => (
              <Methods
                methods={choose().methods}
                busy={choose().busy}
                problem={
                  choose().problem === null
                    ? undefined
                    : problemText(choose().problem as SignInProblem)
                }
                canReset={setupOf(status)?.emailEnabled === true}
                email={email()}
                onCredentials={(typed, password) => {
                  setEmail(typed)
                  void flow.credentials(typed, password)
                }}
                onPasskey={() => void flow.passkey()}
                onRedirect={() => void flow.redirect(props.redirect)}
              />
            )}
          </Show>
        </AuthLayout>
      </Match>
    </Switch>
  )
}

/**
 * The provider already knows this browser (their own site's session): whom it would sign in as,
 * and nothing happens without a yes. Someone else may have left that session behind, so saying it
 * is someone else is as plain as continuing.
 */
const ContinueAs = (props: {
  state: Extract<SignInState, { _tag: "Continue" }>
  onContinue: () => void
  onDecline: () => void
}) => {
  const who = () => props.state.name ?? props.state.email ?? t`this account`
  return (
    <AuthLayout
      title={t`Continue as ${who()}?`}
      description={t`This browser is already signed in to your organization's account.`}
    >
      {/* The address under a name; a name that is the address is said once. */}
      <Show
        when={
          props.state.name !== null && props.state.name !== props.state.email && props.state.email
        }
      >
        {(address) => <p class="text-center text-base text-fg">{address()}</p>}
      </Show>
      <Show when={props.state.problem}>
        {(problem) => <FieldError>{problemText(problem())}</FieldError>}
      </Show>
      <Button
        variant="primary"
        size="lg"
        class="w-full"
        loading={props.state.busy}
        data-step-focus=""
        onClick={() => props.onContinue()}
      >
        {t`Continue as ${who()}`}
      </Button>
      <Button
        size="lg"
        class="w-full"
        disabled={props.state.busy}
        onClick={() => props.onDecline()}
      >
        {t`Not you? Use another account`}
      </Button>
    </AuthLayout>
  )
}

/** The ways to sign in the provider offers: its form first, then passkey and redirect buttons. */
const Methods = (props: {
  methods: ReadonlyArray<SignInMethod>
  /** Whether a reset link can reach anyone: the server sends email. */
  canReset: boolean
  busy: boolean
  problem?: string
  /** The address typed before, when the person came back from the second step. */
  email: string
  onCredentials: (email: string, password: string) => void
  onPasskey: () => void
  onRedirect: () => void
}) => {
  const credentials = () =>
    props.methods.find(
      (method): method is Extract<SignInMethod, { _tag: "Credentials" }> =>
        method._tag === "Credentials",
    )
  const others = () => props.methods.filter((method) => method._tag !== "Credentials")
  return (
    <>
      <Show when={credentials()}>
        {(method) => (
          <form
            class="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              const data = new FormData(event.currentTarget)
              const value = (kind: string) => {
                const field = method().fields.find((candidate) => candidate.kind === kind)
                return field === undefined ? "" : String(data.get(field.name) ?? "")
              }
              props.onCredentials(value("email").trim() || value("text").trim(), value("password"))
            }}
          >
            <For each={method().fields}>
              {(field, index) => {
                const common = {
                  name: field.name,
                  autocomplete: field.autocomplete,
                  // After a refusal the password is where to start again.
                  get "data-step-focus"() {
                    return props.problem !== undefined && field.kind === "password" ? "" : undefined
                  },
                  required: true,
                }
                return (
                  <Field label={fieldLabel(field.kind)}>
                    <Show
                      when={field.kind === "password"}
                      fallback={
                        <Input
                          {...common}
                          type={field.kind === "text" ? "text" : field.kind}
                          value={props.email}
                          // With a mouse, the page opens ready to type; on a touch screen focus
                          // would cover it with the keyboard.
                          ref={(input) => {
                            if (index() !== 0 || props.problem !== undefined) return
                            if (!matchMedia("(pointer: fine)").matches) return
                            queueMicrotask(() => {
                              if (document.activeElement === document.body) input.focus()
                            })
                          }}
                        />
                      }
                    >
                      <PasswordInput {...common} />
                    </Show>
                  </Field>
                )
              }}
            </For>
            {/* About the pair, not one field: an alert, read out as soon as it shows. */}
            <Show when={props.problem}>
              <FieldError>{props.problem}</FieldError>
            </Show>
            <Button type="submit" variant="primary" size="lg" loading={props.busy} class="w-full">
              {t`Sign in`}
            </Button>
            <Show
              when={method().resetUrl}
              fallback={
                <Show when={method().passwordReset && props.canReset}>
                  <a href="/forgot-password" class={cx(link, "self-center text-sm font-normal")}>
                    {t`Forgot your password?`}
                  </a>
                </Show>
              }
            >
              {(resetUrl) => (
                // Passwords live at the provider: it resets them, on its own site.
                <a
                  href={resetUrl()}
                  rel="noreferrer"
                  class={cx(link, "self-center text-sm font-normal")}
                >
                  {t`Forgot your password?`}
                </a>
              )}
            </Show>
          </form>
        )}
      </Show>
      <Show when={credentials() === undefined && props.problem}>
        <FieldError>{props.problem}</FieldError>
      </Show>
      <Show when={credentials() !== undefined && others().length > 0}>
        <div class="flex items-center gap-3 text-xs text-fg-subtle" aria-hidden="true">
          <span class="h-px flex-1 bg-hairline" />
          {t`or`}
          <span class="h-px flex-1 bg-hairline" />
        </div>
      </Show>
      <For each={others()}>
        {(method) =>
          method._tag === "Passkey" ? (
            <Button
              size="lg"
              icon={KeyRound}
              class="w-full"
              disabled={props.busy}
              onClick={props.onPasskey}
            >
              {t`Sign in with a passkey`}
            </Button>
          ) : method._tag === "Redirect" ? (
            <Button
              size="lg"
              variant={credentials() === undefined ? "primary" : "secondary"}
              class="w-full"
              disabled={props.busy}
              data-step-focus={
                credentials() === undefined && props.problem !== undefined ? "" : undefined
              }
              onClick={props.onRedirect}
            >
              {/* The provider's own words for the button ("Sign in with your organization"). */}
              {localized(method.label, i18n.locale)}
            </Button>
          ) : null
        }
      </For>
    </>
  )
}

/** The second step: an authenticator code (or a backup code), and whether to trust this browser. */
const SecondStep = (props: {
  state: Extract<SignInState, { _tag: "SecondStep" }>
  onSubmit: (method: SecondFactorMethod, code: string, trust: boolean) => void
  onBack: () => void
}) => {
  const [method, setMethod] = createSignal<SecondFactorMethod>(props.state.methods[0] ?? "totp")
  const [trust, setTrust] = createSignal(false)
  const other = () => props.state.methods.find((candidate) => candidate !== method())
  return (
    <AuthLayout
      title={t`Confirm it is you`}
      description={
        method() === "totp"
          ? t`Enter the 6-digit code from your authenticator app.`
          : t`Enter one of the backup codes you saved.`
      }
      footer={
        <button type="button" class={cx(link, "font-normal")} onClick={() => props.onBack()}>
          {t`Back to sign in`}
        </button>
      }
    >
      <form
        class="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          const code = String(new FormData(event.currentTarget).get("code") ?? "").trim()
          props.onSubmit(method(), code, trust())
        }}
      >
        <Field
          label={method() === "totp" ? t`Authentication code` : t`Backup code`}
          error={props.state.problem === null ? undefined : problemText(props.state.problem, true)}
        >
          <Input
            name="code"
            inputMode={method() === "totp" ? "numeric" : "text"}
            autocomplete="one-time-code"
            autocapitalize="off"
            spellcheck={false}
            required
            data-step-focus=""
            class="font-mono tracking-widest"
          />
        </Field>
        <Checkbox
          label={t`Trust this browser for 30 days`}
          description={t`It won't ask for a code here again. Not on a shared computer.`}
          checked={trust()}
          onChange={setTrust}
        />
        <Button type="submit" variant="primary" size="lg" loading={props.state.busy} class="w-full">
          {t`Verify`}
        </Button>
        <Show when={other()}>
          {(next) => (
            <button
              type="button"
              class={cx(link, "self-center text-sm font-normal")}
              onClick={() => {
                setMethod(next())
                focusStep()
              }}
            >
              {next() === "backup_code"
                ? t`Use a backup code instead`
                : t`Use the authenticator app`}
            </button>
          )}
        </Show>
      </form>
    </AuthLayout>
  )
}

export const ForgotPasswordPage = () => {
  const status = useQuery(() => setupStatusQuery)
  const [sent, setSent] = createSignal(false)
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal<string>()
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const email = String(new FormData(event.currentTarget as HTMLFormElement).get("email") ?? "")
    setPending(true)
    setFailed(undefined)
    try {
      await callApi((api) => api.auth.requestPasswordReset({ payload: { email: email.trim() } }))
      setSent(true)
    } catch (error) {
      setFailed(
        errorKind(error) === "rateLimited"
          ? t`Too many attempts. Wait a minute and try again.`
          : errorKind(error) === "network"
            ? t`Cannot reach the server. Check your connection.`
            : t`Password resets are not available here. Ask the workspace owner.`,
      )
    } finally {
      setPending(false)
    }
  }
  const back = (
    <a href="/sign-in" class={cx(link, "font-normal")}>
      {t`Back to sign in`}
    </a>
  )
  // A server that sends no email says so first, rather than promising a link that never comes.
  return (
    <Show
      when={status.data?.emailEnabled !== false}
      fallback={
        <AuthLayout
          title={t`Password reset by email is off`}
          description={t`Ask the workspace owner to set a new password for you.`}
          footer={back}
        />
      }
    >
      <AuthLayout
        title={t`Reset your password`}
        description={
          sent()
            ? t`If an account uses that address, a link to set a new password is on its way. It works for one hour.`
            : t`Enter your account's email and we'll send you a link.`
        }
        footer={back}
      >
        <Show
          when={!sent()}
          fallback={
            <LinkButton href="/sign-in" variant="primary" size="lg" class="w-full">
              {t`Back to sign in`}
            </LinkButton>
          }
        >
          <form class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
            <Field label={t`Email`} error={failed()}>
              <Input name="email" type="email" autocomplete="email" required />
            </Field>
            <Button type="submit" variant="primary" size="lg" loading={pending()} class="w-full">
              {t`Send the link`}
            </Button>
          </form>
        </Show>
      </AuthLayout>
    </Show>
  )
}

/**
 * Asking to join: a name and an address. Whether it is allowed is the workspace's sign-up policy;
 * the answer says what happens next (an email, or an administrator's decision).
 */
export const SignupPage = () => {
  const status = useQuery(() => setupStatusQuery)
  const [answer, setAnswer] = createSignal<"email" | "approval" | "closed">()
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal<string>()
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const form = event.currentTarget as HTMLFormElement
    const name = text(form, "name")
    setPending(true)
    setFailed(undefined)
    try {
      const result = await callApi((api) =>
        api.signup.signup({
          payload: { email: text(form, "email"), ...(name === "" ? {} : { name }) },
        }),
      )
      setAnswer(result.delivery)
    } catch (error) {
      if (errorKind(error) === "forbidden") setAnswer("closed")
      else
        setFailed(
          errorKind(error) === "rateLimited"
            ? t`Too many attempts. Wait a minute and try again.`
            : errorKind(error) === "network"
              ? t`Cannot reach the server. Check your connection.`
              : t`Check the address and try again.`,
        )
    } finally {
      setPending(false)
    }
  }
  const back = (
    <a href="/sign-in" class={cx(link, "font-normal")}>
      {t`Back to sign in`}
    </a>
  )
  return (
    <Switch>
      <Match when={answer() === "email"}>
        <AuthLayout
          title={t`Check your email`}
          description={t`A link to finish joining is on its way. Open it on this device.`}
          footer={back}
        />
      </Match>
      <Match when={answer() === "approval"}>
        <AuthLayout
          title={t`Request received`}
          description={t`An administrator will look at it. You will get the link to join once it is approved.`}
          footer={back}
        />
      </Match>
      <Match when={answer() === "closed" || status.data?.signupOpen === false}>
        <AuthLayout
          title={t`Sign-up is closed`}
          description={t`People join this workspace by invitation. Ask someone in it for an invite.`}
          footer={back}
        />
      </Match>
      <Match when={status.data !== undefined}>
        <AuthLayout
          title={t`Create an account`}
          description={t`Only some email domains may join.`}
          footer={back}
        >
          <form class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
            <Field label={t`Your name`} help={t`Optional.`}>
              <Input name="name" autocomplete="name" maxLength={FIELD_LIMITS.personName} />
            </Field>
            <Field label={t`Email`} error={failed()}>
              <Input name="email" type="email" autocomplete="email" required />
            </Field>
            <Button type="submit" variant="primary" size="lg" loading={pending()} class="w-full">
              {t`Create account`}
            </Button>
          </form>
        </AuthLayout>
      </Match>
    </Switch>
  )
}

export const ResetPasswordPage = (props: { token?: string }) => (
  <Show
    when={props.token}
    fallback={
      <AuthLayout
        title={t`This reset link is not valid`}
        description={t`Ask the workspace owner to set a new password for you.`}
        footer={
          <a href="/sign-in" class={cx(link, "font-normal")}>
            {t`Back to sign in`}
          </a>
        }
      />
    }
  >
    {(token) => <NewPassword token={token()} />}
  </Show>
)

const NewPassword = (props: { token: string }) => {
  const [done, setDone] = createSignal(false)
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal<string>()
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const password = String(
      new FormData(event.currentTarget as HTMLFormElement).get("password") ?? "",
    )
    setPending(true)
    setFailed(undefined)
    try {
      await callApi((api) => api.auth.resetPassword({ payload: { token: props.token, password } }))
      setDone(true)
    } catch (error) {
      setFailed(
        errorKind(error) === "validation" && validationField(error) === "password"
          ? t`Choose a longer password.`
          : t`This link has expired or was used already. Ask for a new one.`,
      )
    } finally {
      setPending(false)
    }
  }
  return (
    <AuthLayout
      title={done() ? t`Password changed` : t`Choose a new password`}
      description={done() ? t`Sign in with your new password.` : undefined}
    >
      <Show
        when={!done()}
        fallback={
          <LinkButton
            href="/sign-in"
            variant="primary"
            size="lg"
            class="w-full"
          >{t`Sign in`}</LinkButton>
        }
      >
        <form class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
          <PasswordField label={t`New password`} error={failed()} />
          <Button type="submit" variant="primary" size="lg" loading={pending()} class="w-full">
            {t`Change password`}
          </Button>
        </form>
      </Show>
    </AuthLayout>
  )
}

const text = (form: HTMLFormElement, name: string) => {
  const value = new FormData(form).get(name)
  return typeof value === "string" ? value.trim() : ""
}

/** Signs in with what was just set up, then opens the app; a refusal leaves for the sign-in page. */
const signInAfter = async (email: string, password: string) => {
  const result = await liveSignInDeps()
    .credentials({ email, password })
    .catch(() => null)
  enter(result?._tag === "SignedIn" ? "/" : "/sign-in")
}

/** A password input with a button that shows what was typed, for checking it before sending. */
const PasswordInput = (props: Omit<ComponentProps<typeof Input>, "type" | "end">) => {
  const [shown, setShown] = createSignal(false)
  return (
    <Input
      {...props}
      type={shown() ? "text" : "password"}
      end={
        <button
          type="button"
          class={cx(iconButton("ghost", "sm"), "-me-2 text-fg-subtle pointer-coarse:size-11")}
          aria-label={t`Show password`}
          aria-pressed={shown()}
          onClick={() => setShown(!shown())}
        >
          <Show when={shown()} fallback={<Eye size={16} aria-hidden="true" />}>
            <EyeOff size={16} aria-hidden="true" />
          </Show>
        </button>
      }
    />
  )
}

const PasswordField = (props: { error?: string; label?: string }) => {
  const minimum = FIELD_LIMITS.passwordMin
  return (
    <Field
      label={props.label ?? t`Password`}
      help={t`At least ${minimum} characters.`}
      error={props.error}
    >
      <PasswordInput
        name="password"
        autocomplete="new-password"
        minLength={FIELD_LIMITS.passwordMin}
        required
      />
    </Field>
  )
}

export const SetupPage = (props: { token?: string }) => {
  const queryClient = useQueryClient()
  const [pending, setPending] = createSignal(false)
  const [failure, setFailure] = createSignal<{ field: string; message: string }>()
  const [components, setComponents] = createSignal<ReadonlySet<string>>(new Set())
  const errorFor = (field: string) => (failure()?.field === field ? failure()?.message : undefined)

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const form = event.currentTarget as HTMLFormElement
    const input = {
      components: [...components()] as Array<ComponentId>,
      token: text(form, "token"),
      workspaceName: text(form, "workspaceName"),
      name: text(form, "name"),
      email: text(form, "email"),
      password: String(new FormData(form).get("password") ?? ""),
      timezone: deviceZone(),
    }
    setPending(true)
    setFailure(undefined)
    try {
      await callApi((api) => api.setup.complete({ payload: input }))
    } catch (error) {
      setPending(false)
      const field = errorKind(error) === "forbidden" ? "token" : (validationField(error) ?? "form")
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
    // Set up now: the status read before is no longer true.
    queryClient.removeQueries({ queryKey: setupStatusQuery.queryKey })
    await signInAfter(input.email, input.password)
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
        <SetupComponentOffer chosen={components()} onChange={setComponents} />
        <Show when={failure()?.field === "form"}>
          <FieldError>{failure()?.message}</FieldError>
        </Show>
        <Button type="submit" variant="primary" size="lg" loading={pending()} class="w-full">
          {t`Create workspace`}
        </Button>
      </form>
    </AuthLayout>
  )
}

export const JoinPage = (props: { token: string }) => {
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
        api.join.accept({
          payload: {
            token: props.token,
            name: text(form, "name"),
            password,
            timezone: deviceZone(),
          },
        }),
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
    await signInAfter(preview.data?.email ?? "", password)
  }

  return (
    <Show
      when={!preview.isError}
      fallback={
        <AuthLayout
          title={t`Invite unavailable`}
          description={t`This invite has expired or was already used. Ask for a new one.`}
          footer={
            <a href="/sign-in" class={cx(link, "font-normal")}>
              {t`Back to sign in`}
            </a>
          }
        />
      }
    >
      <AuthLayout
        title={preview.data ? t`Join ${preview.data.workspaceName}` : t`Join the workspace`}
        description={preview.data ? undefined : t`Checking the invite…`}
      >
        <form class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
          {/* The address is the invite's: shown so the person knows which account they create. */}
          <Field label={t`Email`}>
            <Input name="email" type="email" value={preview.data?.email ?? ""} readOnly />
          </Field>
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
            {t`Create account and join`}
          </Button>
        </form>
      </AuthLayout>
    </Show>
  )
}
