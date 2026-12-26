import { Button } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import {
  setReauthPrompt,
  type ReauthAnswer,
  type ReauthRequest,
  type ReauthWay,
} from "@audit/web-core/reauth"
import { t } from "@lingui/core/macro"
import { createSignal, createUniqueId, Match, onCleanup, Show, Switch } from "solid-js"

const wayName = (way: ReauthWay["_tag"]) =>
  way === "Password"
    ? t`Password`
    : way === "Code"
      ? t`Authenticator code`
      : way === "Redirect"
        ? t`Sign in again`
        : t`Server code`

const refusalText = (refused: string) =>
  refused === "rate_limited"
    ? t`Too many attempts. Wait a minute and try again.`
    : refused === "invalid"
      ? t`That is not in the right form. Check it and try again.`
      : t`That did not work. Check it and try again.`

/**
 * "Confirm it is you": a sensitive action (sign-in settings, roles, components) asks once, in the
 * ways the active provider allows for this session. Registered as web-core's reauth prompt while
 * the shell is open; cancelling ends the action quietly.
 */
export const ReauthDialog = () => {
  const formId = createUniqueId()
  const [request, setRequest] = createSignal<ReauthRequest>()
  const [way, setWay] = createSignal<ReauthWay["_tag"]>("Password")
  let answer: ((value: ReauthAnswer | null) => void) | undefined

  setReauthPrompt((next) => {
    const { promise, resolve } = Promise.withResolvers<ReauthAnswer | null>()
    answer = resolve
    setWay(next.ways[0]?._tag ?? "Password")
    setRequest(next)
    return promise
  })
  onCleanup(() => setReauthPrompt(null))

  const close = (value: ReauthAnswer | null) => {
    answer?.(value)
    answer = undefined
    setRequest(undefined)
  }

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    const value = String(new FormData(event.currentTarget as HTMLFormElement).get("secret") ?? "")
    close(
      way() === "Password"
        ? { password: value }
        : way() === "Code"
          ? { code: value.trim() }
          : { serverCode: value.trim() },
    )
  }

  return (
    <Dialog
      open={request() !== undefined}
      onOpenChange={(open) => {
        if (!open) close(null)
      }}
      title={t`Confirm it is you`}
      description={t`This change needs a fresh confirmation, even while you are signed in.`}
      footer={
        <>
          <Button onClick={() => close(null)}>{t`Cancel`}</Button>
          <Show
            when={way() === "Redirect"}
            fallback={
              <Button type="submit" form={formId} variant="primary">
                {t`Confirm`}
              </Button>
            }
          >
            <Button variant="primary" onClick={() => close({ redirect: true })}>
              {t`Continue to sign in`}
            </Button>
          </Show>
        </>
      }
    >
      <form id={formId} class="flex flex-col gap-4" onSubmit={submit}>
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
        <Switch>
          <Match when={way() === "Redirect"}>
            <p class="text-base text-fg">
              {t`You leave this page for the sign-in provider and come back here to finish.`}
            </p>
          </Match>
          <Match when={true}>
            <Field
              label={wayName(way())}
              help={
                way() === "ServerCode"
                  ? t`Run audit auth reauth-code on the server and enter the code it prints.`
                  : undefined
              }
              error={
                request()?.refused === null || request()?.refused === undefined
                  ? undefined
                  : refusalText(request()?.refused ?? "")
              }
            >
              <Input
                name="secret"
                type={way() === "Password" ? "password" : "text"}
                autocomplete={way() === "Password" ? "current-password" : "one-time-code"}
                required
              />
            </Field>
          </Match>
        </Switch>
      </form>
    </Dialog>
  )
}
