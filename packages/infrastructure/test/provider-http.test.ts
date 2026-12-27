/**
 * What the sign-in provider client refuses to reach: metadata addresses in every disguise, plain
 * HTTP on the open network, and a name server that never answers.
 */
import { expect, test } from "bun:test"
import { isLinkLocalAddress } from "@audit/infrastructure/address"
import { makeProviderHttp } from "@audit/infrastructure/auth/provider-http"
import { Effect } from "effect"

test.each([
  "169.254.169.254",
  "fe80::1",
  "fe80::1%eth0",
  "::ffff:169.254.169.254",
  "::169.254.169.254",
  "64:ff9b::a9fe:a9fe",
  "2002:a9fe:a9fe::1",
  "fd00:ec2::254",
])("%s is link-local", (address) => {
  expect(isLinkLocalAddress(address)).toBe(true)
})

test.each(["93.184.216.34", "::1", "2606:4700::1111", "64:ff9b::808:808", "2002:808:808::"])(
  "%s is not link-local",
  (address) => {
    expect(isLinkLocalAddress(address)).toBe(false)
  },
)

const reached: Array<string> = []
const base = (async (input: string | URL | Request) => {
  reached.push(String(input))
  return new Response("{}", { status: 200 })
}) as unknown as typeof fetch

const call = (url: string, options: { allowPrivate: boolean; resolve: () => Promise<string[]> }) =>
  Effect.runPromise(
    makeProviderHttp({ ...options, base, timeoutMs: 200 })
      .fetch(url)
      .pipe(
        Effect.map(() => "reached"),
        Effect.catch((error) => Effect.succeed(error.reason)),
      ),
  )

test("plain HTTP reaches only a private address the server allows", async () => {
  const publicHost = async () => ["93.184.216.34"]
  const privateHost = async () => ["10.0.0.5"]
  expect(await call("http://idp.example/token", { allowPrivate: true, resolve: publicHost })).toBe(
    "plain_http",
  )
  expect(
    await call("https://idp.example/token", { allowPrivate: false, resolve: publicHost }),
  ).toBe("reached")
  expect(
    await call("http://idp.internal/token", { allowPrivate: true, resolve: privateHost }),
  ).toBe("reached")
  expect(
    await call("https://idp.internal/token", { allowPrivate: false, resolve: privateHost }),
  ).toBe("private")
})

/** What a server allowing private addresses answers: which kind of answer, or why none. */
const fetchOf = (publicOnly: boolean, resolve: () => Promise<string[]>) =>
  Effect.runPromise(
    makeProviderHttp({ allowPrivate: true, resolve, base, timeoutMs: 200 })
      .fetch("https://idp.example/token", { publicOnly })
      .pipe(
        Effect.map((response) => (response.private ? "private answer" : "public answer")),
        Effect.catch((error) => Effect.succeed(error.reason)),
      ),
  )

test("publicOnly refuses a private address even where the server allows them", async () => {
  const privateHost = async () => ["10.0.0.5"]
  expect(await fetchOf(false, privateHost)).toBe("private answer")
  expect(await fetchOf(true, privateHost)).toBe("private")
  expect(await fetchOf(true, async () => ["93.184.216.34"])).toBe("public answer")
})

test("a name server that never answers counts as the provider being down", async () => {
  const silent = () => new Promise<string[]>(() => {})
  expect(await call("https://idp.example/token", { allowPrivate: false, resolve: silent })).toBe(
    "unresolved",
  )
})
