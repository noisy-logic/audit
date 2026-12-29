/**
 * The GitHub component in the real server against the fake GitHub: the package is built with a
 * test entry whose only difference is that GitHub's requests go to the fake (the package's own
 * entry passes no transport), installed by the owner, and set up over HTTP as an admin would.
 */
import { expect } from "bun:test"
import { startTestServer, type TestServer } from "@audit/component-sdk/testing/server"
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { FakeGitHub, FakeRepo, FakeUser } from "./fake-github.ts"

const ROOT = join(import.meta.dir, "../..")

export interface Member {
  readonly userId: string
  readonly cookie: string
}

export interface GitHubServer {
  readonly server: TestServer
  readonly appId: string
  readonly installation: number
  readonly owner: Member
  /** A request as a browser sends it, redirects not followed. */
  readonly call: (method: string, path: string, cookie: string, body?: unknown) => Promise<Response>
  readonly json: <A>(method: string, path: string, cookie: string, body?: unknown) => Promise<A>
  readonly addMember: (name: string) => Promise<Member>
  /** The person links their GitHub account; the page it lands on, as query parameters. */
  readonly connect: (person: Member, github: FakeUser) => Promise<Record<string, string>>
  readonly stop: () => Promise<void>
}

export const eventually = async <A>(check: () => Promise<A | undefined>, ms = 20_000) => {
  const until = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() > until) throw new Error("timed out waiting")
    // Jobs and durable events run in the background of the real server.
    await Bun.sleep(100)
  }
}

const withFlow = (cookie: string, response: Response) => {
  const set = response.headers.get("set-cookie")
  return set === null ? cookie : `${cookie}; ${set.split(";")[0]}`
}

const landing = (response: Response) => {
  expect(response.status).toBe(303)
  return Object.fromEntries(new URL(response.headers.get("location")!).searchParams)
}

/** Starts the server, registers the app on `fake` as the owner and installs it on `repos`. */
export const startGitHubServer = async (
  fake: FakeGitHub,
  ownerGitHub: FakeUser,
  repos: ReadonlyArray<FakeRepo>,
): Promise<GitHubServer> => {
  const work = await mkdtemp(join(tmpdir(), "audit-github-server-"))
  const dir = join(work, "github")
  await mkdir(join(dir, "src"), { recursive: true })
  await cp(join(ROOT, "audit-component.json"), join(dir, "audit-component.json"))
  await cp(join(ROOT, "migrations"), join(dir, "migrations"), { recursive: true })
  await cp(join(ROOT, "src/style.css"), join(dir, "src/style.css"))
  await Bun.write(
    join(dir, "src/web.tsx"),
    `export { default } from ${JSON.stringify(join(ROOT, "src/web.tsx"))}\n`,
  )
  await Bun.write(
    join(dir, "src/server.ts"),
    `import { createGitHubServer } from ${JSON.stringify(join(ROOT, "src/github.ts"))}
const origin = ${JSON.stringify(fake.origin)}
export default createGitHubServer({
  transport: async (host, url, init) => {
    if (host !== ${JSON.stringify(fake.host)}) throw new Error(host + " is not reachable in this test")
    const real = new URL(url)
    const headers = new Headers(init.headers)
    headers.set("x-fake-host", real.hostname)
    return fetch(origin + real.pathname + real.search, { ...init, headers, redirect: "manual" })
  },
})
`,
  )
  const server = await startTestServer({ components: [dir] })
  const call = (method: string, path: string, cookie: string, body?: unknown) =>
    fetch(`${server.origin}${path}`, {
      method,
      redirect: "manual",
      headers: {
        origin: server.origin,
        cookie,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const json = async <A>(method: string, path: string, cookie: string, body?: unknown) => {
    const response = await call(method, path, cookie, body)
    const text = await response.text()
    if (response.status >= 300)
      throw new Error(`${method} ${path}: HTTP ${response.status} ${text}`)
    return (text === "" ? {} : JSON.parse(text)) as A
  }

  const started = await call("POST", "/api/components/github/apps", server.ownerCookie, {
    host: fake.host,
  })
  expect(started.status).toBe(200)
  const ownerFlow = withFlow(server.ownerCookie, started)
  const { url, manifest } = (await started.json()) as { url: string; manifest: string }
  const code = fake.createApp(manifest, ownerGitHub.login)
  const appId = landing(
    await call(
      "GET",
      `/api/components/github/apps/created?code=${code}&state=${new URL(url).searchParams.get("state")}`,
      ownerFlow,
    ),
  ).registered!
  const install = await call("POST", `/api/components/github/apps/${appId}/install`, ownerFlow)
  const { url: installUrl } = (await install.json()) as { url: string }
  const installed = fake.installAndAuthorize(ownerGitHub, installUrl, repos)
  expect(
    landing(
      await call(
        "GET",
        `/api/components/github/oauth/callback/${appId}?code=${installed.code}&state=${installed.state}&installation_id=${installed.installation}`,
        withFlow(ownerFlow, install),
      ),
    ),
  ).toEqual({ installed: String(installed.installation) })

  return {
    server,
    appId,
    installation: installed.installation,
    owner: { userId: server.owner.userId, cookie: server.ownerCookie },
    call,
    json,
    addMember: async (name) => {
      const { person, cookie } = await server.addMember(name)
      return { userId: person.userId, cookie }
    },
    connect: async (person, github) => {
      const begun = await call("POST", "/api/components/github/connect", person.cookie, {
        app: appId,
      })
      const cookie = withFlow(person.cookie, begun)
      const { url: authorizeUrl } = (await begun.json()) as { url: string }
      const { code: granted, state } = fake.authorize(github, authorizeUrl)
      return landing(
        await call(
          "GET",
          `/api/components/github/oauth/callback/${appId}?code=${granted}&state=${state}`,
          cookie,
        ),
      )
    },
    stop: async () => {
      await server.stop()
      await rm(work, { recursive: true, force: true })
    },
  }
}
