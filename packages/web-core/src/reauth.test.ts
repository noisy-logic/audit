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

const harness = (answers: ReadonlyArray<ReauthAnswer | null>, accepted = "right") => {
  const asked: Array<ReauthRequest> = []
  const queue = [...answers]
  const redirected: Array<ReauthAction> = []
  const deps: ProofDeps = {
    prompt: async (request) => {
      asked.push(request)
      return queue.shift() ?? null
    },
    security: async () => ({ reauthentication: ["password", "code", "server_code"] }),
    reauthenticate: async (input) => {
      if ("password" in input && input.password === accepted) return "proof-1"
      throw new ApiError("Forbidden", { message: "The password is not correct" })
    },
    redirect: async (action) => {
      redirected.push(action)
      return new Promise<never>(() => {})
    },
  }
  return { deps, asked, redirected }
}

test("an action that needs no proof runs once, asking nothing", async () => {
  const { deps, asked } = harness([])
  expect(await withProofUsing(deps, "roles.manage", async () => "done")).toBe("done")
  expect(asked).toEqual([])
})

test("proof required: asks, gets a proof, runs again once with it", async () => {
  const { deps, asked } = harness([{ password: "wrong" }, { password: "right" }])
  const seen: Array<Readonly<Record<string, string>>> = []
  const result = await withProofUsing(deps, "roles.manage", async (headers) => {
    seen.push(headers)
    if (headers["Reauth-Proof"] === undefined) throw proofRequired()
    return "changed"
  })
  expect(result).toBe("changed")
  expect(seen).toEqual([{}, { "Reauth-Proof": "proof-1" }])
  expect(asked.map((request) => request.refused)).toEqual([null, "wrong"])
  expect(asked[0]!.ways.map((way) => way._tag)).toEqual(["Password", "Code", "ServerCode"])
})

test("cancelling ends the action without running it again", async () => {
  const { deps } = harness([null])
  let runs = 0
  const attempt = withProofUsing(deps, "roles.manage", async () => {
    runs++
    throw proofRequired()
  })
  await expect(attempt).rejects.toBeInstanceOf(ReauthCancelled)
  expect(runs).toBe(1)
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
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  expect(redirected).toEqual(["auth.settings"])
})

test("ways follow the provider: redirect only when it has one", () => {
  expect(reauthWays({ reauthentication: ["redirect", "server_code"] })).toEqual([
    { _tag: "Redirect" },
    { _tag: "ServerCode" },
  ])
})
