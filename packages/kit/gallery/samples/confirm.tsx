import ShieldCheck from "lucide-solid/icons/shield-check"
import { createSignal, For, Match, Show, Switch } from "solid-js"
import { Button } from "../../src/button.tsx"
import { SegmentedControl } from "../../src/choice.tsx"
import { Dialog } from "../../src/dialog.tsx"
import { Field, Input } from "../../src/field.tsx"
import { PageHeader } from "../../src/page.tsx"
import { cx, page } from "../../src/recipes.ts"

type Way = "Password" | "Code" | "Redirect" | "ServerCode"

const WAY_NAMES: Record<Way, string> = {
  Password: "Password",
  Code: "Authenticator code",
  Redirect: "Sign in again",
  ServerCode: "Server code",
}

/** One state of the dialog, as the app draws it after an answer. */
interface ConfirmState {
  readonly id: string
  readonly label: string
  readonly ways: ReadonlyArray<Way>
  readonly way: Way
  readonly withCode?: boolean
  readonly checking?: boolean
  readonly error?: string
  readonly switched?: string
  readonly password?: string
}

const ALL: ReadonlyArray<Way> = ["Password", "Code", "Redirect", "ServerCode"]

const STATES: ReadonlyArray<ConfirmState> = [
  { id: "password", label: "Asking", ways: ALL, way: "Password" },
  {
    id: "checking",
    label: "Checking",
    ways: ALL,
    way: "Password",
    checking: true,
    password: "correct horse",
  },
  {
    id: "wrong",
    label: "Wrong password",
    ways: ALL,
    way: "Password",
    error: "That did not work. Check it and try again.",
    password: "not the password",
  },
  {
    id: "needs-code",
    label: "Code with the password",
    ways: ["Password", "ServerCode"],
    way: "Password",
    withCode: true,
    password: "correct horse",
  },
  {
    id: "limit",
    label: "Limit",
    ways: ALL,
    way: "Password",
    error: "Too many attempts. Wait a minute and try again.",
    password: "not the password",
  },
  {
    id: "unavailable",
    label: "Provider down",
    ways: ALL,
    way: "Password",
    error: "The sign-in service is not answering. Try again in a moment.",
    password: "correct horse",
  },
  {
    id: "no-password",
    label: "No password",
    ways: ALL,
    way: "Code",
    switched: "This account has no password here. Confirm another way.",
  },
  { id: "redirect", label: "Redirect", ways: ["Redirect", "ServerCode"], way: "Redirect" },
  {
    id: "redirect-down",
    label: "Redirect down",
    ways: ["Redirect", "ServerCode"],
    way: "Redirect",
    error: "The sign-in service is not answering. Try again in a moment.",
  },
  { id: "server-code", label: "Server code", ways: ["Redirect", "ServerCode"], way: "ServerCode" },
]

/**
 * The web app's "Confirm it is you" dialog (`apps/web/src/shell/reauth-dialog.tsx`) in each state
 * its answers lead to, composed from the same kit parts, for the visual and focus pass. Opens on
 * the state in the address's `?state=`.
 */
export const ConfirmSample = () => {
  const initial = STATES.find(
    (state) => state.id === new URLSearchParams(location.search).get("state"),
  )
  const [open, setOpen] = createSignal<ConfirmState | undefined>(initial)
  return (
    <div class={cx(page.frame, "flex flex-col gap-6")}>
      <PageHeader title="Confirm it is you" />
      <div class="flex flex-wrap gap-2">
        <For each={STATES}>
          {(state) => (
            <Button icon={ShieldCheck} onClick={() => setOpen(state)}>
              {state.label}
            </Button>
          )}
        </For>
      </div>
      <Show when={open()} keyed>
        {(state) => <ConfirmDialogSample state={state} onClose={() => setOpen(undefined)} />}
      </Show>
    </div>
  )
}

const ConfirmDialogSample = (props: { state: ConfirmState; onClose: () => void }) => {
  const [way, setWay] = createSignal<Way>(props.state.way)
  const checking = () => props.state.checking === true
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) props.onClose()
      }}
      title="Confirm it is you"
      description="This change needs a fresh confirmation, even while you are signed in."
      footer={
        <>
          <Button disabled={checking()} onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Show
            when={way() === "Redirect"}
            fallback={
              <Button variant="primary" loading={checking()}>
                Confirm
              </Button>
            }
          >
            <Button variant="primary">Continue to sign in</Button>
          </Show>
        </>
      }
    >
      <form class="flex flex-col gap-4" onSubmit={(event) => event.preventDefault()}>
        <Show when={props.state.ways.length > 1}>
          <SegmentedControl
            label="How to confirm"
            fill
            value={way()}
            onChange={(value) => setWay(value as Way)}
            options={props.state.ways.map((candidate) => ({
              value: candidate,
              label: WAY_NAMES[candidate],
            }))}
          />
        </Show>
        <Show when={props.state.switched}>
          {(text) => <p class="text-base text-fg">{text()}</p>}
        </Show>
        <Switch>
          <Match when={way() === "Redirect"}>
            <p class="text-base text-fg">
              You leave this page for the sign-in provider and come back here to finish.
            </p>
            <Show when={props.state.error}>
              {(text) => (
                <p role="alert" class="text-sm text-danger">
                  {text()}
                </p>
              )}
            </Show>
          </Match>
          <Match when={way() === "Password"}>
            <Field label="Password" error={props.state.error}>
              <Input
                name="password"
                type="password"
                data-autofocus={props.state.withCode === true ? undefined : ""}
                value={props.state.password ?? ""}
                readOnly={checking()}
                required
              />
            </Field>
            <Show when={props.state.withCode}>
              <Field
                label="Authenticator code"
                help="Your account also asks for the 6-digit code from your authenticator app."
              >
                <Input
                  name="code"
                  inputMode="numeric"
                  data-autofocus=""
                  maxLength={6}
                  required
                  class="font-mono tracking-widest"
                />
              </Field>
            </Show>
          </Match>
          <Match when={way() === "Code"}>
            <Field label="Authenticator code">
              <Input
                name="code"
                inputMode="numeric"
                data-autofocus=""
                maxLength={6}
                required
                class="font-mono tracking-widest"
              />
            </Field>
          </Match>
          <Match when={way() === "ServerCode"}>
            <Field
              label="Server code"
              help="Run audit auth reauth-code on the server and enter the code it prints."
            >
              <Input name="serverCode" spellcheck={false} required data-autofocus="" />
            </Field>
          </Match>
        </Switch>
      </form>
    </Dialog>
  )
}
