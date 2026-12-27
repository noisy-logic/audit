import { expect, test } from "bun:test"
import { PROOF_REQUIRED, type ReauthAction } from "@audit/domain/auth/schema"
import { ApiError } from "./api.ts"
import {
  type ProofDeps,
  ReauthCancelled,
  type ReauthAnswer,
  type ReauthRequest,
  reauthWays,
  withProofUsing,
} from "./reauth.ts"

const proofRequired = () =>
  new ApiError("Forbidden", { action: "roles.manage", message: PROOF_REQUIRED })

/** Answers like the server: the password "right", with code "123456" when `twoFactor` is on. */
const harness = (
  answers: ReadonlyArray<ReauthAnswer | null>,
  options: { readonly twoFactor?: boolean; readonly held?: string } = {},
) => {
  const asked: Array<ReauthRequest> = []
  const queue = [...answers]
  const redirected: Array<ReauthAction> = []
  let closed = 0
  let held = options.held ?? null
  const deps: ProofDeps = {
    prompt: {
      ask: async (request) => {
        asked.push(request)
        return queue.shift() ?? null
      },
      close: () => {
        closed++
      },
    },
    security: async () => ({ reauthentication: ["password", "code", "server_code"] }),
    reauthenticate: async (input) => {
      if (!("password" in input)) {
        throw new ApiError("ValidationError", { message: "Enter your password", field: "password" })
      }
      if (input.password !== "right") {
        throw new ApiError("Forbidden", { message: "The password is not correct" })
      }
      if (options.twoFactor === true && !("code" in input)) {
        throw new ApiError("ValidationError", { message: "Enter the code", field: "code" })
      }
      if (options.twoFactor === true && "code" in input && input.code !== "123456") {
        throw new ApiError("Forbidden", { message: "The code is not correct" })
      }
      return "proof-1"
    },
    redirect: async (action) => {
      redirected.push(action)
      return new Promise<never>(() => {})
    },
    held: () => {
      const proof = held
      held = null
      return proof
    },
  }
  return { deps, asked, redirected, closed: () => closed }
}

const needingProof =
  (seen: Array<Readonly<Record<string, string>>>) =>
  async (headers: Readonly<Record<string, string>>) => {
    seen.push(headers)
    if (headers["Reauth-Proof"] === undefined) throw proofRequired()
    return "changed"
  }

test("an action that needs no proof runs once, asking nothing", async () => {
  const { deps, asked } = harness([])
  expect(await withProofUsing(deps, "roles.manage", async () => "done")).toBe("done")
  expect(asked).toEqual([])
})

test("proof required: asks in one dialog until right, runs again once with the proof", async () => {
  const { deps, asked, closed } = harness([{ password: "wrong" }, { password: "right" }])
  const seen: Array<Readonly<Record<string, string>>> = []
  expect(await withProofUsing(deps, "roles.manage", needingProof(seen))).toBe("changed")
  expect(seen).toEqual([{}, { "Reauth-Proof": "proof-1" }])
  expect(asked.map((request) => request.refused)).toEqual([null, "wrong"])
  expect(asked[0]!.ways.map((way) => way._tag)).toEqual(["Password", "Code", "ServerCode"])
  expect(closed()).toBe(1)
})

test("a provider that wants the code with the password asks for both, then takes both", async () => {
  const { deps, asked } = harness(
    [
      { password: "right" },
      { password: "right", code: "000000" },
      { password: "right", code: "123456" },
    ],
    { twoFactor: true },
  )
  expect(await withProofUsing(deps, "auth.settings", needingProof([]))).toBe("changed")
  expect(asked.map(({ refused, way, withCode }) => ({ refused, way, withCode }))).toEqual([
    { refused: null, way: "Password", withCode: false },
    { refused: "needs_code", way: "Password", withCode: true },
    { refused: "wrong", way: "Password", withCode: true },
  ])
})

test("a code alone where a password is needed points to the password", async () => {
  const { deps, asked } = harness([{ code: "123456" }, { password: "right" }])
  await withProofUsing(deps, "roles.manage", needingProof([]))
  expect(asked[1]).toMatchObject({ refused: "needs_password", way: "Password" })
})

test("a limit and a provider that is down are said in the dialog, which stays open", async () => {
  let calls = 0
  const { deps, asked, closed } = harness([{ password: "right" }, { password: "right" }, null])
  const limited: ProofDeps = {
    ...deps,
    reauthenticate: async () => {
      calls++
      throw calls === 1
        ? new ApiError("RateLimited", { retryAfterSeconds: 30 })
        : new ApiError("AuthUnavailable", { message: "down" })
    },
  }
  await expect(withProofUsing(limited, "roles.manage", needingProof([]))).rejects.toBeInstanceOf(
    ReauthCancelled,
  )
  expect(asked.map((request) => request.refused)).toEqual([null, "rate_limited", "unavailable"])
  expect(closed()).toBe(1)
})

test("cancelling ends the action without running it again", async () => {
  const { deps, closed } = harness([null])
  let runs = 0
  const attempt = withProofUsing(deps, "roles.manage", async () => {
    runs++
    throw proofRequired()
  })
  await expect(attempt).rejects.toBeInstanceOf(ReauthCancelled)
  expect(runs).toBe(1)
  expect(closed()).toBe(1)
})

test("other refusals pass through untouched; a redirect provider sends the browser away", async () => {
  const { deps, redirected } = harness([{ redirect: true }])
  const denied = new ApiError("Forbidden", { action: "roles.manage", message: "Not yours" })
  await expect(
    withProofUsing(deps, "roles.manage", async () => {
      throw denied
    }),
  ).rejects.toBe(denied)
  void withProofUsing(deps, "auth.settings", async () => {
    throw proofRequired()
  })
  for (let tick = 0; tick < 5; tick++) await Promise.resolve()
  expect(redirected).toEqual(["auth.settings"])
})

test("the proof a redirect brought back is used first, without asking", async () => {
  const { deps, asked } = harness([], { held: "from-redirect" })
  const seen: Array<Readonly<Record<string, string>>> = []
  expect(await withProofUsing(deps, "auth.settings", needingProof(seen))).toBe("changed")
  expect(seen).toEqual([{ "Reauth-Proof": "from-redirect" }])
  expect(asked).toEqual([])
})

test("ways follow the provider: redirect only when it has one", () => {
  expect(reauthWays({ reauthentication: ["redirect", "server_code"] })).toEqual([
    { _tag: "Redirect" },
    { _tag: "ServerCode" },
  ])
})
