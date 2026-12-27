/**
 * With `AUTH_ALLOW_PRIVATE_URLS=true`, an issuer on the open network must not point this server
 * at the private network through the endpoints its discovery document names.
 */
import { expect, test } from "bun:test"
import type { AuthCheck, AuthFetchResponse, ComponentAuth } from "@audit/component-sdk/server"
import { createProvider } from "../src/provider.ts"

/** A host that allows private addresses, as the setting does; `internal.example` is private. */
const hostFor = (issuer: string) => {
  const asked: Array<{ url: string; publicOnly: boolean }> = []
  const auth: ComponentAuth = {
    provider: () => {},
    fetch: async (url, init) => {
      const publicOnly = init?.publicOnly === true
      asked.push({ url, publicOnly })
      const isPrivate = new URL(url).hostname === "internal.example"
      if (isPrivate && publicOnly) {
        throw Object.assign(new Error(`${url} could not be reached: private`), { code: "private" })
      }
      const answer = (body: unknown, status = 200): AuthFetchResponse => ({
        status,
        headers: new Headers(),
        body: JSON.stringify(body),
        private: isPrivate,
      })
      if (url.endsWith("/.well-known/openid-configuration")) {
        return answer({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: "https://internal.example/token",
          jwks_uri: "https://internal.example/jwks",
        })
      }
      if (url.endsWith("/jwks")) return answer({ keys: [] })
      return answer({ error: "invalid_grant" }, 400)
    },
  }
  return { auth, asked }
}

const internal = (asked: ReadonlyArray<{ url: string; publicOnly: boolean }>) =>
  asked.filter(({ url }) => url.startsWith("https://internal.example/"))

const failures = (checks: ReadonlyArray<AuthCheck>) =>
  checks.filter((step) => !step.ok).map((step) => JSON.stringify(step.message))

test("a public issuer's private endpoints are never reached", async () => {
  const issuer = "https://id.example.com"
  const { auth, asked } = hostFor(issuer)
  const checks = await createProvider(auth).checkConnection!({ issuer, clientId: "audit" })
  expect(internal(asked).length).toBeGreaterThan(0)
  expect(internal(asked).every(({ publicOnly }) => publicOnly)).toBe(true)
  expect(failures(checks)).toEqual([
    expect.stringContaining("could not be reached: private"),
    expect.stringContaining("could not be reached: private"),
  ])
})

test("a private issuer's private endpoints are reached", async () => {
  const issuer = "https://internal.example"
  const { auth, asked } = hostFor(issuer)
  const checks = await createProvider(auth).checkConnection!({ issuer, clientId: "audit" })
  expect(internal(asked).every(({ publicOnly }) => !publicOnly)).toBe(true)
  expect(failures(checks).join(" ")).not.toContain("private")
})
