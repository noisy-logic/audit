import { Button } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { Dialog } from "@audit/kit/dialog"
import { Field, FieldError, Input } from "@audit/kit/field"
import {
  setReauthPrompt,
  takeReauthReturn,
  type ReauthAnswer,
  type ReauthRefusal,
  type ReauthRequest,
  type ReauthWay,
} from "@audit/web-core/reauth"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { createSignal, createUniqueId, Match, onCleanup, onMount, Show, Switch } from "solid-js"

const wayName = (way: ReauthWay["_tag"]) =>
  way === "Password"
    ? t`Password`
    : way === "Code"
      ? t`Authenticator code`
      : way === "Redirect"
        ? t`Sign in again`
        : t`Server code`

/** What went wrong with the last answer, said at the field to fix. */
const refusalText = (refused: ReauthRefusal): string | undefined => {
  switch (refused) {
    case "wrong":
      return t`That did not work. Check it and try again.`
    case "invalid":
      return t`That is not in the right form. Check it and try again.`
    case "rate_limited":
      return t`Too many attempts. Wait a minute and try again.`
    case "unavailable":
      return t`The sign-in service is not answering. Try again in a moment.`
    case "network":
      return t`Cannot reach the server. Check your connection.`
    case "needs_password":
      return t`Enter your password to confirm.`
    // Not a mistake: the dialog asks for something else and says so where it asks.
    case "needs_code":
    case "no_password":
    case "no_code":
      return undefined
  }
}

/** Why the dialog asks for another way than the one tried. */
const switchedText = (refused: ReauthRefusal | null): string | undefined =>
  refused === "no_password"
    ? t`This account has no password here. Confirm another way.`
    : refused === "no_code"
      ? t`This account has no authenticator app. Confirm another way.`
      : undefined

/** What the page says when it comes back from confirming at the provider. */
const announceReturn = () => {
  const returned = takeReauthReturn()
  if (returned === null) return
  if (returned._tag === "Confirmed") {
    toast({
      title: t`You confirmed it is you`,
      description: t`Make the change again to finish it. It goes through without asking.`,
      tone: "success",
    })
    return
  }
  toast({
    title: t`Confirming did not finish`,
    description:
      returned.reason === "other_account"
        ? t`You signed in as someone else there. Nothing was changed.`
        : returned.reason === "refused"
          ? t`The sign-in provider did not confirm it is you. Nothing was changed.`
          : t`It took too long or was started elsewhere. Nothing was changed; try again.`,
    tone: "error",
  })
}

/**
 * "Confirm it is you": a sensitive action (sign-in settings, roles, components) asks in the ways
 * the active provider allows for this session. Registered as web-core's reauth prompt while the
 * shell is open. The dialog stays open from the first question to the end: an answer being checked
 * keeps what was typed, a refusal is said at the field to fix, which takes focus (and so is read
 * out), and a provider that wants the authenticator code with the password asks for it next to the
 * password already typed. Cancelling ends the action quietly.
 */
export const ReauthDialog = () => {
  const formId = createUniqueId()
  const [request, setRequest] = createSignal<ReauthRequest>()
  const [way, setWay] = createSignal<ReauthWay["_tag"]>("Password")
  const [checking, setChecking] = createSignal(false)
  let answer: ((value: ReauthAnswer | null) => void) | undefined
  let form: HTMLFormElement | undefined

  /** Focus on the field to fix, with its text selected so typing replaces it. */
  const focusField = (name: string) => {
    const field = form?.querySelector<HTMLInputElement>(`input[name="${name}"]`)
    if (field === null || field === undefined) return
    field.focus()
    field.select()
  }

  setReauthPrompt({
    ask: (next) => {
      const { promise, resolve } = Promise.withResolvers<ReauthAnswer | null>()
      answer = resolve
      setWay(next.way)
      setRequest(next)
      setChecking(false)
      if (next.refused !== null) {
        // After the dialog drew the request: the field it now asks for may be new.
        queueMicrotask(() =>
          focusField(
            next.way === "Password"
              ? next.refused === "needs_code"
                ? "code"
                : "password"
              : next.way === "Code"
                ? "code"
                : "serverCode",
          ),
        )
      }
      return promise
    },
    close: () => {
      answer = undefined
      setRequest(undefined)
      setChecking(false)
    },
  })
  onCleanup(() => setReauthPrompt(null))
  onMount(announceReturn)

  const reply = (value: ReauthAnswer | null) => {
    const resolve = answer
    answer = undefined
    if (value !== null) setChecking(true)
    resolve?.(value)
  }

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    if (checking()) return
    const data = new FormData(event.currentTarget as HTMLFormElement)
    const value = (name: string) => String(data.get(name) ?? "")
    const current = way()
    reply(
      current === "Password"
        ? request()?.withCode === true
          ? { password: value("password"), code: value("code").trim() }
          : { password: value("password") }
        : current === "Code"
          ? { code: value("code").trim() }
          : { serverCode: value("serverCode").trim() },
    )
  }

  /**
   * The refusal, said at the field the current way asks for first. Gone while an answer is being
   * checked, so a second refusal in the same words is a new alert.
   */
  const error = () => {
    if (checking()) return undefined
    const refused = request()?.refused
    return refused === null || refused === undefined ? undefined : refusalText(refused)
  }

  return (
    <Dialog
      open={request() !== undefined}
      onOpenChange={(open) => {
        // An answer being checked finishes first: it may already have changed something.
        if (!open && !checking()) reply(null)
      }}
      title={t`Confirm it is you`}
      description={t`This change needs a fresh confirmation, even while you are signed in.`}
      footer={
        <>
          <Button disabled={checking()} onClick={() => reply(null)}>
            {t`Cancel`}
          </Button>
          <Show
            when={way() === "Redirect"}
            fallback={
              <Button type="submit" form={formId} variant="primary" loading={checking()}>
                {t`Confirm`}
              </Button>
            }
          >
            <Button
              variant="primary"
              loading={checking()}
              onClick={() => reply({ redirect: true })}
            >
              {t`Continue to sign in`}
            </Button>
          </Show>
        </>
      }
    >
      <form
        id={formId}
        ref={(element) => (form = element)}
        class="flex flex-col gap-4"
        onSubmit={submit}
      >
        <Show when={(request()?.ways.length ?? 0) > 1}>
          <SegmentedControl
            label={t`How to confirm`}
            fill
            value={way()}
            onChange={(value) => setWay(value as ReauthWay["_tag"])}
            options={(request()?.ways ?? []).map((candidate) => ({
              value: candidate._tag,
              label: wayName(candidate._tag),
            }))}
          />
        </Show>
        <Show when={switchedText(request()?.refused ?? null)}>
          {(text) => <p class="text-base text-fg">{text()}</p>}
        </Show>
        <Switch>
          <Match when={way() === "Redirect"}>
            <p class="text-base text-fg">
              {t`You leave this page for the sign-in provider and come back here to finish.`}
            </p>
            <Show when={error()}>{(text) => <FieldError>{text()}</FieldError>}</Show>
          </Match>
          <Match when={way() === "Password"}>
            <Field label={wayName("Password")} error={error()}>
              <Input
                name="password"
                type="password"
                data-autofocus={request()?.withCode === true ? undefined : ""}
                autocomplete="current-password"
                readOnly={checking()}
                required
              />
            </Field>
            <Show when={request()?.withCode}>
              <Field
                label={wayName("Code")}
                help={t`Your account also asks for the 6-digit code from your authenticator app.`}
              >
                <Input
                  name="code"
                  inputMode="numeric"
                  data-autofocus=""
                  autocomplete="one-time-code"
                  maxLength={6}
                  readOnly={checking()}
                  required
                  class="font-mono tracking-widest"
                />
              </Field>
            </Show>
          </Match>
          <Match when={way() === "Code"}>
            <Field label={wayName("Code")} error={error()}>
              <Input
                name="code"
                inputMode="numeric"
                data-autofocus=""
                autocomplete="one-time-code"
                maxLength={6}
                readOnly={checking()}
                required
                class="font-mono tracking-widest"
              />
            </Field>
          </Match>
          <Match when={way() === "ServerCode"}>
            <Field
              label={wayName("ServerCode")}
              help={t`Run audit auth reauth-code on the server and enter the code it prints.`}
              error={error()}
            >
              <Input
                name="serverCode"
                data-autofocus=""
                autocomplete="one-time-code"
                autocapitalize="off"
                spellcheck={false}
                readOnly={checking()}
                required
              />
            </Field>
          </Match>
        </Switch>
      </form>
    </Dialog>
  )
}
