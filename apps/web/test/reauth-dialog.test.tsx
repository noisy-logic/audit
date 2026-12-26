/**
 * "Confirm it is you" through the dialog itself, against real servers: the lab of the sign-in
 * spec (`e2e/support/auth-lab.ts`, in a Bun process of its own) runs an app server per provider.
 * The page's requests go there through `fetch`, with this browser's cookies, so every answer the
 * dialog handles comes from the server: a wrong password, the limit, the provider down, a code
 * printed on the server, Better Auth asking for the code with the password (`needs_code`), the
 * company password service, and OpenID Connect confirming by redirect.
 */
import "../../../packages/web-core/test/dom.ts"
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { callApi } from "@audit/web-core/api"
import { ReauthCancelled, withProof } from "@audit/web-core/reauth"
import { type Notice, setToaster } from "@audit/web-core/toast"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { expectFocus, render, settle } from "../../../packages/kit/test/dom.ts"
import { installFakeFetch } from "../../../packages/web-core/test/api.ts"
import { ReauthDialog } from "../src/shell/reauth-dialog.tsx"

setDefaultTimeout(60_000)

interface People {
  readonly owner: string
  readonly member: string
  readonly twoStep: string
}

interface Lab {
  readonly control: string
  readonly password: string
  readonly fake: { origin: string; people: People }
  readonly passwordService: { origin: string; people: People }
  readonly oidc: { origin: string; issuer: string; people: People }
  readonly better: { origin: string; people: People; ownerTotpSecret: string }
}

/** Bun's own fetch: the page's `fetch` is the DOM's, routed to the lab below. */
const network = Bun.fetch
const infoFile = join(tmpdir(), `audit-reauth-lab-${process.pid}.json`)
let lab: Lab
let servers: ReturnType<typeof Bun.spawn> | undefined

/** One browser: the server it talks to and its cookies. */
let origin = ""
const cookies = new Map<string, string>()

const keep = (response: Response) => {
  for (const header of response.headers.getSetCookie()) {
    const [pair = ""] = header.split(";")
    const name = pair.slice(0, pair.indexOf("="))
    const value = pair.slice(pair.indexOf("=") + 1)
    if (/max-age=0/i.test(header) || value === "") cookies.delete(name)
    else cookies.set(name, value)
  }
}

/** A request as this browser sends it to `origin`, redirects not followed. */
const send = async (method: string, path: string, body?: string, headers: HeadersInit = {}) => {
  const response = await network(`${origin}${path}`, {
    method,
    redirect: "manual",
    headers: {
      ...Object.fromEntries(new Headers(headers)),
      origin,
      ...(cookies.size === 0
        ? {}
        : { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; ") }),
    },
    ...(body === undefined ? {} : { body }),
  })
  keep(response)
  return response
}

/** The page's `fetch`: to the lab server this browser uses. */
const pageFetch = async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  const body =
    request.method === "GET" || request.method === "HEAD" ? undefined : await request.text()
  const answer = await send(request.method, `${url.pathname}${url.search}`, body, request.headers)
  return new Response(await answer.text(), {
    status: answer.status,
    headers: { "content-type": answer.headers.get("content-type") ?? "application/json" },
  })
}

const control = async (path: string, body?: unknown) => {
  const response = await network(`${lab.control}${path}`, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  })
  expect(response.ok).toBe(true)
  return response.status === 204 ? {} : ((await response.json()) as Record<string, string>)
}

/** A fresh browser at `at`, signed in as `email` with mail and password. */
const signIn = async (at: string, email: string, totpSecret?: string) => {
  origin = at
  cookies.clear()
  const json = { "content-type": "application/json" }
  const first = await send(
    "POST",
    "/api/auth/sign-in/email",
    JSON.stringify({ email, password: lab.password }),
    json,
  )
  expect(first.status).toBe(200)
  const step = (await first.json()) as { _tag: string }
  if (step._tag !== "SecondFactor") return
  const code = (await control(`/totp?secret=${totpSecret ?? ""}`)).code
  const second = await send(
    "POST",
    "/api/auth/sign-in/second-factor",
    JSON.stringify({ method: "totp", code }),
    json,
  )
  expect(second.status).toBe(200)
}

/** A fresh browser at the OpenID Connect server, signed in at the issuer as `email`. */
const signInAtIssuer = async (email: string) => {
  origin = lab.oidc.origin
  cookies.clear()
  await control("/oidc/sign-in", { email })
  const started = await send(
    "POST",
    "/api/auth/redirect/start",
    JSON.stringify({ purpose: "sign_in" }),
    { "content-type": "application/json" },
  )
  const { url } = (await started.json()) as { url: string }
  return followIssuer(url)
}

/** The issuer's authorization and the app's callback; where the app sends the browser then. */
const followIssuer = async (url: string) => {
  const authorized = await network(url, { redirect: "manual" })
  const back = new URL(authorized.headers.get("location") ?? "")
  const done = await send("GET", `${back.pathname}${back.search}`)
  return done.headers.get("location") ?? ""
}

let roles = 0
/** The sensitive action: a role, which needs a fresh proof for `roles.manage`. */
const createRole = () =>
  withProof("roles.manage", (headers) =>
    callApi(
      (api) =>
        api.roles.create({
          payload: { name: `Reviewers ${++roles}`, permissions: ["trail.read"] },
        }),
      undefined,
      headers,
    ),
  )

/** Retries `check` until it stops throwing, as the page settles. */
const waitFor = async <A,>(check: () => A, options: { readonly timeout: number }): Promise<A> => {
  const deadline = Date.now() + options.timeout
  for (;;) {
    try {
      return check()
    } catch (error) {
      if (Date.now() > deadline) throw error
      await Bun.sleep(25)
    }
  }
}

const notices: Array<Notice> = []

beforeAll(async () => {
  globalThis.fetch = Object.assign(pageFetch, { preconnect: () => {} }) as typeof fetch
  setToaster((notice) => notices.push(notice))
  servers = Bun.spawn(["bun", join(import.meta.dir, "../e2e/support/auth-lab.ts"), infoFile], {
    cwd: join(import.meta.dir, ".."),
    env: {
      ...process.env,
      TEST_DATABASE_URL:
        process.env.TEST_DATABASE_URL ?? "postgres://audit:audit@127.0.0.1:5432/audit",
    },
    stdout: "inherit",
    stderr: "inherit",
  })
  for (let waited = 0; !(await Bun.file(infoFile).exists()); waited += 250) {
    if (waited > 150_000 || servers.exitCode !== null) throw new Error("the lab did not start")
    await Bun.sleep(250)
  }
  lab = (await Bun.file(infoFile).json()) as Lab
}, 180_000)

afterAll(async () => {
  installFakeFetch()
  servers?.kill("SIGTERM")
  await servers?.exited
  await Bun.file(infoFile)
    .unlink()
    .catch(() => undefined)
})

/** Queries over the whole page, as `render` gives them. */
type Screen = ReturnType<typeof render>["screen"]

/** The dialog drawn, with the field named `label` in it. */
const opened = async (screen: Screen, label: string) => {
  await waitFor(() => screen.getByRole("dialog", { name: "Confirm it is you" }), {
    timeout: 10_000,
  })
  return field(screen, label)
}

/** The text field labelled `label` (the ways to confirm are labelled alike). */
const field = (screen: Screen, label: string) =>
  screen.getByLabelText(label, { selector: "input:not([type='radio'])" }) as HTMLInputElement

const confirmButton = (screen: Screen) => screen.getByRole("button", { name: "Confirm" })

const closed = (screen: Screen) =>
  waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), { timeout: 10_000 })

describe("the fake provider", () => {
  test("a wrong password is said at the field, which keeps it and takes focus; then it runs", async () => {
    await signIn(lab.fake.origin, lab.fake.people.owner)
    const { screen, user } = render(() => <ReauthDialog />)
    const action = createRole()
    const password = await opened(screen, "Password")
    await user.type(password, "not their password")
    await user.click(confirmButton(screen))
    await waitFor(() => screen.getByText("That did not work. Check it and try again."), {
      timeout: 10_000,
    })
    await settle()
    expectFocus(password)
    expect(password.value).toBe("not their password")
    expect(password.getAttribute("aria-invalid")).toBe("true")

    await user.clear(password)
    await user.type(password, lab.password)
    await user.click(confirmButton(screen))
    expect((await action).name).toEqual({ en: `Reviewers ${roles}` })
    await closed(screen)
  })

  test("a code printed on the server", async () => {
    await signIn(lab.fake.origin, lab.fake.people.owner)
    const { screen, user } = render(() => <ReauthDialog />)
    const action = createRole()
    await opened(screen, "Password")
    await user.click(screen.getByRole("radio", { name: "Server code" }))
    const { code } = await control("/fake/server-code", { email: lab.fake.people.owner })
    await user.type(field(screen, "Server code"), code ?? "")
    await user.click(confirmButton(screen))
    await action
    await closed(screen)
  })

  test("the provider down is said in the dialog, which stays open until it answers", async () => {
    await signIn(lab.fake.origin, lab.fake.people.owner)
    const { screen, user } = render(() => <ReauthDialog />)
    const action = createRole()
    const password = await opened(screen, "Password")
    await user.type(password, lab.password)
    await control("/fake", { down: true })
    try {
      await user.click(confirmButton(screen))
      await waitFor(
        () => screen.getByText("The sign-in service is not answering. Try again in a moment."),
        { timeout: 10_000 },
      )
      await settle()
      expectFocus(password)
      expect(password.value).toBe(lab.password)
    } finally {
      await control("/fake", { down: false })
    }
    await user.click(confirmButton(screen))
    await action
    await closed(screen)
  })

  // Last here: the owner's confirmations stay limited for 15 minutes after it.
  test("the limit: said in the dialog; cancelling ends the action quietly", async () => {
    await signIn(lab.fake.origin, lab.fake.people.owner)
    const { screen, user } = render(() => <ReauthDialog />)
    const action = createRole()
    const settled = action.then(
      () => "done",
      (error: unknown) => error,
    )
    const password = await opened(screen, "Password")
    await user.type(password, "wrong")
    for (let attempt = 0; attempt < 11; attempt++) {
      await user.click(confirmButton(screen))
      await waitFor(() => expect(confirmButton(screen).getAttribute("aria-busy")).toBeNull(), {
        timeout: 10_000,
      })
      if (screen.queryByText("Too many attempts. Wait a minute and try again.") !== null) break
    }
    expect(screen.getByText("Too many attempts. Wait a minute and try again.")).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Cancel" }))
    expect(await settled).toBeInstanceOf(ReauthCancelled)
    await closed(screen)
  })
})

describe("Better Auth with its two-factor step", () => {
  test("asks for the code next to the password already typed, then takes both", async () => {
    await signIn(lab.better.origin, lab.better.people.owner, lab.better.ownerTotpSecret)
    const { screen, user } = render(() => <ReauthDialog />)
    const action = createRole()
    const password = await opened(screen, "Password")
    await user.type(password, lab.password)
    await user.click(confirmButton(screen))
    const code = await waitFor(() => field(screen, "Authenticator code"), { timeout: 10_000 })
    expect(
      screen.getByText("Your account also asks for the 6-digit code from your authenticator app."),
    ).toBeTruthy()
    await settle()
    expectFocus(code)
    expect(password.value).toBe(lab.password)

    await user.type(code, (await control(`/totp?secret=${lab.better.ownerTotpSecret}`)).code ?? "")
    await user.click(confirmButton(screen))
    await action
    await closed(screen)
  })
})

describe("a company password service", () => {
  test("confirms with the password it keeps", async () => {
    await signIn(lab.passwordService.origin, lab.passwordService.people.owner)
    const { screen, user } = render(() => <ReauthDialog />)
    const action = createRole()
    await user.type(await opened(screen, "Password"), lab.password)
    await user.click(confirmButton(screen))
    await action
    await closed(screen)
  })
})

/** happy-dom's own controls, which the DOM's types do not know. */
const happyDom = () => {
  const window: unknown = globalThis
  if (typeof window !== "object" || window === null || !("happyDOM" in window)) {
    throw new Error("not in happy-dom")
  }
  return window.happyDOM as { setURL: (url: string) => void }
}

describe("OpenID Connect, confirming by redirect", () => {
  /** Where the page was sent by `location.assign`. */
  let left: Array<string> = []

  beforeAll(() => {
    Object.defineProperty(window.location, "assign", {
      configurable: true,
      value: (url: string) => left.push(url),
    })
  })
  afterAll(() => {
    Reflect.deleteProperty(window.location, "assign")
    happyDom().setURL("http://localhost/")
  })

  /** Leaves for the issuer from the dialog; where the app sends the page back to. */
  const leaveAndComeBack = async (asWhom: string) => {
    const { screen, user } = render(() => <ReauthDialog />)
    void createRole().catch(() => undefined)
    await waitFor(() => screen.getByRole("dialog", { name: "Confirm it is you" }), {
      timeout: 10_000,
    })
    left = []
    await user.click(screen.getByRole("button", { name: "Continue to sign in" }))
    await waitFor(() => expect(left).toHaveLength(1), { timeout: 10_000 })
    await control("/oidc/sign-in", { email: asWhom })
    return followIssuer(left[0] ?? "")
  }

  test("the proof comes back in the address and the same action uses it without asking", async () => {
    const back = await signInAtIssuer(lab.oidc.people.owner)
    expect(back).toBe("/")
    const location = await leaveAndComeBack(lab.oidc.people.owner)
    expect(location).toStartWith("/#reauth=")
    happyDom().setURL(`http://localhost${location}`)
    notices.length = 0
    const { screen } = render(() => <ReauthDialog />)
    expect(notices.map((notice) => notice.title)).toEqual(["You confirmed it is you"])
    expect(window.location.hash).toBe("")
    await createRole()
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  test("signing in there as someone else changes nothing and says so", async () => {
    await signInAtIssuer(lab.oidc.people.owner)
    const location = await leaveAndComeBack(lab.oidc.people.member)
    expect(location).toBe("/#error=other_account")
    happyDom().setURL(`http://localhost${location}`)
    notices.length = 0
    render(() => <ReauthDialog />)
    expect(notices).toEqual([
      {
        title: "Confirming did not finish",
        description: "You signed in as someone else there. Nothing was changed.",
        tone: "error",
      },
    ])
  })
})
