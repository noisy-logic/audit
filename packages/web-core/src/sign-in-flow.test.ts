import { expect, test } from "bun:test"
import type { SignInDescription, SignInResult } from "@audit/domain/auth/schema"
import { ApiError } from "./api.ts"
import { createSignInFlow, type SignInDeps, type SignInState } from "./sign-in-flow.ts"

const builtin: SignInDescription = {
  provider: "builtin",
  label: "audit",
  status: "ready",
  methods: [
    {
      _tag: "Credentials",
      fields: [
        { name: "email", kind: "email", autocomplete: "username" },
        { name: "password", kind: "password", autocomplete: "current-password" },
      ],
      passwordReset: true,
    },
    { _tag: "Passkey" },
  ],
  secondFactor: ["totp", "backup_code"],
}

const signedIn: SignInResult = {
  _tag: "SignedIn",
  userId: "0190a3c4-0000-7000-8000-0000000000aa" as never,
  twoFactorRequired: false,
}

const flowWith = (overrides: Partial<SignInDeps>) => {
  const states: Array<SignInState> = []
  const navigated: Array<string> = []
  const deps: SignInDeps = {
    describe: async () => builtin,
    credentials: async () => signedIn,
    secondFactor: async () => signedIn,
    passkeyOptions: async () => ({ challenge: "c" }),
    assert: async () => ({ id: "k" }),
    passkey: async () => signedIn,
    redirectStart: async () => ({ url: "https://idp.example/authorize" }),
    continueShow: async () => ({ email: "ana@example.test", name: "Ana", returnTo: "/docs" }),
    continueConfirm: async () => signedIn,
    continueDecline: async () => undefined,
    navigate: (url) => navigated.push(url),
    ...overrides,
  }
  const flow = createSignInFlow(deps, (state) => states.push(state))
  return { flow, states, navigated }
}

test("offers the provider's methods; a password with a second step goes through it", async () => {
  const { flow } = flowWith({
    credentials: async () => ({ _tag: "SecondFactor", methods: ["totp", "backup_code"] }),
  })
  await flow.start()
  expect(flow.state()).toMatchObject({ _tag: "Choose", methods: builtin.methods, problem: null })
  await flow.credentials("ana@example.test", "right")
  expect(flow.state()).toMatchObject({ _tag: "SecondStep", methods: ["totp", "backup_code"] })
  await flow.secondFactor("totp", "123456", true)
  expect(flow.state()).toMatchObject({ _tag: "SignedIn", twoFactorRequired: false })
})

test("a session the browser held signs in only after a yes to whom it continues as", async () => {
  const declined = flowWith({})
  await declined.flow.start(null, true)
  expect(declined.flow.state()).toMatchObject({ _tag: "Continue", email: "ana@example.test" })
  await declined.flow.decline()
  expect(declined.flow.state()).toMatchObject({ _tag: "Choose", problem: null })

  const confirmed = flowWith({})
  await confirmed.flow.start(null, true)
  await confirmed.flow.continueAs()
  expect(confirmed.flow.state()).toMatchObject({ _tag: "SignedIn", returnTo: "/docs" })

  const lapsed = flowWith({
    continueConfirm: async () => {
      throw new ApiError("Unauthorized", { message: "Nothing to continue with" })
    },
  })
  await lapsed.flow.start(null, true)
  await lapsed.flow.continueAs()
  expect(lapsed.flow.state()).toMatchObject({
    _tag: "Choose",
    problem: { _tag: "Redirect", reason: "expired" },
  })
})

test("a wrong password, a wrong code and a limit are told apart from the provider being down", async () => {
  let down = false
  const { flow } = flowWith({
    credentials: async () => {
      if (down) throw new ApiError("AuthUnavailable", { message: "down" })
      throw new ApiError("Unauthorized", { message: "The email or password is not correct" })
    },
    secondFactor: async () => {
      throw new ApiError("RateLimited", { retryAfterSeconds: 30 })
    },
  })
  await flow.start()
  await flow.credentials("ana@example.test", "wrong")
  expect(flow.state()).toMatchObject({ _tag: "Choose", problem: { _tag: "Refused" } })
  down = true
  await flow.credentials("ana@example.test", "right")
  expect(flow.state()).toEqual({ _tag: "Unavailable" })

  const second = flowWith({
    credentials: async () => ({ _tag: "SecondFactor", methods: ["totp"] }),
    secondFactor: async () => {
      throw new ApiError("RateLimited", { retryAfterSeconds: 30 })
    },
  })
  await second.flow.start()
  await second.flow.credentials("ana@example.test", "right")
  await second.flow.secondFactor("totp", "000000", false)
  expect(second.flow.state()).toMatchObject({
    _tag: "SecondStep",
    problem: { _tag: "RateLimited", retryAfterSeconds: 30 },
  })
})

test("recovery mode and an unloaded provider offer no form", async () => {
  const recovery = flowWith({ describe: async () => ({ ...builtin, status: "recovery" }) })
  await recovery.flow.start()
  expect(recovery.flow.state()).toEqual({ _tag: "Recovery" })
  const down = flowWith({
    describe: async () => {
      throw new ApiError("AuthUnavailable", { message: "down" })
    },
  })
  await down.flow.start()
  expect(down.flow.state()).toEqual({ _tag: "Unavailable" })
})

test("a redirect leaves; one that came back with an error says why", async () => {
  const { flow, navigated } = flowWith({})
  await flow.start("refused")
  expect(flow.state()).toMatchObject({ problem: { _tag: "Redirect", reason: "refused" } })
  await flow.redirect("/projects")
  expect(flow.state()).toEqual({ _tag: "Redirecting" })
  expect(navigated).toEqual(["https://idp.example/authorize"])
})

test("a passkey cancelled in the browser is no error", async () => {
  const { flow } = flowWith({ assert: async () => null })
  await flow.start()
  await flow.passkey()
  expect(flow.state()).toMatchObject({ _tag: "Choose", problem: null, busy: false })
})

test("a new attempt takes the last refusal away, so a second refusal in the same words is new", async () => {
  const { flow, states } = flowWith({
    credentials: async () => ({ _tag: "SecondFactor", methods: ["totp"] }),
    secondFactor: async () => {
      throw new ApiError("Unauthorized", { message: "That code did not work" })
    },
  })
  await flow.start()
  await flow.credentials("ana@example.test", "right")
  await flow.secondFactor("totp", "000000", false)
  const first = flow.state()
  expect(first).toMatchObject({ _tag: "SecondStep", problem: { _tag: "Refused" } })
  const sent = states.length
  await flow.secondFactor("totp", "111111", false)
  expect(states.slice(sent)).toMatchObject([
    { _tag: "SecondStep", busy: true, problem: null },
    { _tag: "SecondStep", busy: false, problem: { _tag: "Refused" } },
  ])
})
