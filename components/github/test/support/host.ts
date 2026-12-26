/**
 * The GitHub component on the SDK's test host, against a fake GitHub: Postgres for its schema,
 * the host's rules and the manifest check as in the app. `setUp` plays the admin's browser
 * through registering the app and installing it.
 */
import { join } from "node:path"
import { type ComponentUser, type LinkProvider } from "@audit/component-sdk/server"
import { createTestHost, member, readManifest, type TestHost } from "@audit/component-sdk/testing"
import { expect } from "bun:test"
import { createGitHubServer } from "../../src/github.ts"
import type { GitHubTimings } from "../../src/options.ts"
import { COOKIE } from "../../src/states.ts"
import { type FakeGitHub, type FakeRepo, type FakeUser } from "./fake-github.ts"

export { member, type TestHost }

const root = join(import.meta.dir, "../..")

export const makeHost = async (fake: FakeGitHub, timings: Partial<GitHubTimings> = {}) => {
  const host = await createTestHost({
    manifest: await readManifest(root),
    migrations: join(root, "migrations"),
    url: "https://app.example.test",
  })
  // Webhooks the fake sends land on the component's hook route.
  fake.send = (url, init) =>
    host.callHook("POST", new URL(url).pathname.slice("/hooks/github".length), init)
  const server = createGitHubServer({ transport: fake.transport, timings })
  let provider: LinkProvider | undefined
  // The provider itself, for what the host does not show: how long it may keep an answer.
  const stop = await host.start({
    activate: (given) =>
      server.activate!({
        ...given,
        links: {
          ...given.links,
          provide: (id, found) => {
            provider = found
            given.links.provide(id, found)
          },
        },
      }),
  })
  return { host, stop, provider: () => provider! }
}

/** The browser's cookie from a response, as a `cookie` header. */
export const cookieOf = (response: Response, previous = "") => {
  const set = response.headers.get("set-cookie")
  return set === null ? previous : set.split(";")[0]!
}

export const json = async <A>(response: Response): Promise<A> => {
  const text = await response.text()
  if (response.status >= 400) throw new Error(`HTTP ${response.status}: ${text}`)
  return (text === "" ? {} : JSON.parse(text)) as A
}

/** Where a redirect to one of the component's pages points, with its query. */
export const landing = (response: Response) => {
  expect(response.status).toBe(303)
  const url = new URL(response.headers.get("location")!)
  return { path: url.pathname, query: Object.fromEntries(url.searchParams) }
}

export interface Setup {
  readonly host: TestHost
  readonly admin: ComponentUser
  readonly adminCookie: string
  readonly appId: string
  readonly installation: number
}

/**
 * The admin registers the app on `fake` through the manifest flow and installs it on
 * `account` with `repos`, linking their own GitHub account `adminGitHub` on the way.
 */
export const setUp = async (
  host: TestHost,
  fake: FakeGitHub,
  adminGitHub: FakeUser,
  repos: ReadonlyArray<FakeRepo>,
  org?: string,
): Promise<Setup> => {
  const admin = member("Ada", "admin")
  host.people.add(admin)
  if (fake.enterprise)
    await host.changeSettings({ scope: "workspace" }, { enterprise_hosts: fake.host })
  const started = await host.call(admin, "POST", "/apps", { body: { host: fake.host } })
  const adminCookie = cookieOf(started)
  const { url, manifest } = await json<{ url: string; manifest: string }>(started)
  const state = new URL(url).searchParams.get("state")!
  const code = fake.createApp(manifest, adminGitHub.login)
  const created = landing(
    await host.call(admin, "GET", `/apps/created?code=${code}&state=${state}`, {
      headers: { cookie: adminCookie },
    }),
  )
  expect(created.query.registered).toBeDefined()
  const appId = created.query.registered!
  const install = await json<{ url: string }>(
    await host.call(admin, "POST", `/apps/${appId}/install`, { headers: { cookie: adminCookie } }),
  )
  const installed = fake.installAndAuthorize(adminGitHub, install.url, repos, org)
  const done = landing(
    await host.call(
      admin,
      "GET",
      `/oauth/callback/${appId}?code=${installed.code}&state=${installed.state}&installation_id=${installed.installation}&setup_action=install`,
      {
        headers: { cookie: adminCookie },
      },
    ),
  )
  expect(done.query).toEqual({ installed: String(installed.installation) })
  return { host, admin, adminCookie, appId, installation: installed.installation }
}

/** A person connects their own GitHub account through the authorize page. */
export const connect = async (
  host: TestHost,
  fake: FakeGitHub,
  person: ComponentUser,
  github: FakeUser,
  appId: string,
) => {
  const started = await host.call(person, "POST", "/connect", { body: { app: appId } })
  const cookie = cookieOf(started)
  const { url } = await json<{ url: string }>(started)
  const { code, state } = fake.authorize(github, url)
  return landing(
    await host.call(person, "GET", `/oauth/callback/${appId}?code=${code}&state=${state}`, {
      headers: { cookie },
    }),
  )
}

export { COOKIE }
