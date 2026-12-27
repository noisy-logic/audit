import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import * as identity from "@audit/application/identity/commands"
import { RESET_IDENTIFIER_PREFIX } from "@audit/application/identity/reset-token"
import { sha256Hex } from "@audit/application/shared/tokens"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, PASSWORD, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { type BuiltinProvider, makeBuiltinProvider } from "@audit/infrastructure/auth/builtin"
import { makeAuthCipher } from "@audit/infrastructure/auth/cipher"
import { Effect } from "effect"

let database: TestDatabase
let owner: Person
let member: Person
let builtin: BuiltinProvider
const sent: string[] = []

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  member = await addPerson(database, owner, "Member", "member")
  builtin = makeBuiltinProvider({
    config: database.config,
    clientIpHeader: "x-audit-client-ip",
    trail: async () => {},
    sendResetPassword: async ({ url }) => {
      sent.push(url)
    },
    checkPassword: async () => null,
    cipher: makeAuthCipher(database.config.secretKey),
  })
}, 60_000)

afterAll(async () => {
  await builtin.close()
  await database.drop()
})

const request = { headers: new Headers({ "user-agent": "test" }) }

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

const signsIn = async (email: string, password: string) => {
  const step = await run(builtin.provider.signInCredentials!({ email, password }, {}, request))
  return step._tag
}

const tokenOf = (link: string) => new URL(link).searchParams.get("token") ?? ""

const storedIdentifiers = async (value: string) => {
  const rows = await database.superuser`
    select identifier from verification where value = ${value}`
  return rows.map((row: { identifier: unknown }) => String(row.identifier))
}

describe("password reset tokens", () => {
  test("a reset the person asks for is stored hashed, works once, and names the account", async () => {
    const before = sent.length
    await run(builtin.provider.requestPasswordReset!(owner.email, request, {}))
    expect(sent.length).toBe(before + 1)

    const link = sent[before]!
    expect(new URL(link).pathname).toBe("/reset-password")
    const token = tokenOf(link)
    expect(token.length).toBeGreaterThan(0)
    expect(await storedIdentifiers(owner.userId)).toEqual([
      `${RESET_IDENTIFIER_PREFIX}${sha256Hex(token)}`,
    ])

    const reset = builtin.provider.resetPassword!
    expect(await run(reset(token, "a-brand-new-passphrase", request, {}))).toBe(owner.userId)
    expect(await run(reset(token, "another-passphrase-1", request, {}))).toBeNull()
    expect(await signsIn(owner.email, "a-brand-new-passphrase")).toBe("Proven")
    expect(await signsIn(owner.email, PASSWORD)).toBe("Invalid")
  })

  test("a reset an admin sends from the console emails a link that works the same way", async () => {
    const mailed = database.mail.length
    const issued = await runAs(
      database,
      owner.actor,
    )(identity.createPasswordResetLink.execute(member.userId))
    expect(issued._tag).toBe("Emailed")
    const text = database.mail[mailed]?.text ?? ""
    const token = tokenOf(text.match(/https?:\/\/\S+/)?.[0] ?? "http://invalid")

    const subject = await run(
      builtin.provider.resetPassword!(token, "member-new-passphrase", request, {}),
    )
    expect(subject).toBe(member.userId)
    expect(await signsIn(member.email, "member-new-passphrase")).toBe("Proven")
  })
})
