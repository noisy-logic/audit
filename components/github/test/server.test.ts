/**
 * GitHub inside the real server: the package built as the builder builds it, set up by the owner
 * over HTTP against the fake GitHub, with core's link cache, search, export and audit log.
 *
 * - Two people with different access never see each other's card, also when they ask at the
 *   same time, and access removed on GitHub hides the card right after the event.
 * - Nothing of a private item (title, label) is stored outside the component's own schema, nor
 *   shown in search, the picker, exports or the audit log.
 *
 * The one seam: the test builds its own entry that sends GitHub's requests to the fake. The
 * package's entry passes no transport, so no built package can do that.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { startTestServer, type TestServer } from "@audit/component-sdk/testing/server"
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FakeGitHub, type FakeRepo, type FakeUser } from "./support/fake-github.ts"

setDefaultTimeout(120_000)

const ROOT = join(import.meta.dir, "..")

let fake: FakeGitHub
let server: TestServer
let work: string
let octo: FakeUser
let miaGitHub: FakeUser
let vault: FakeRepo
let api: FakeRepo
let mia: { userId: string; cookie: string }
let bo: { userId: string; cookie: string }
let cy: { userId: string; cookie: string }
let appId: string
let clientSecret: string

const build = async () => {
  const dir = join(work, "github")
  await mkdir(join(dir, "src"), { recursive: true })
  await cp(join(ROOT, "audit-component.json"), join(dir, "audit-component.json"))
  await cp(join(ROOT, "migrations"), join(dir, "migrations"), { recursive: true })
  await Bun.write(
    join(dir, "src/server.ts"),
    `import { createGitHubServer } from ${JSON.stringify(join(ROOT, "src/github.ts"))}
const origin = ${JSON.stringify(fake.origin)}
export default createGitHubServer({
  transport: async (host, url, init) => {
    if (host !== "github.com") throw new Error(host + " is not reachable in this test")
    const real = new URL(url)
    const headers = new Headers(init.headers)
    headers.set("x-fake-host", real.hostname)
    return fetch(origin + real.pathname + real.search, { ...init, headers, redirect: "manual" })
  },
})
`,
  )
  return dir
}

/** A request as a browser would send it: the session cookie and the component's flow cookie. */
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

const withFlow = (cookie: string, response: Response) => {
  const set = response.headers.get("set-cookie")
  return set === null ? cookie : `${cookie}; ${set.split(";")[0]}`
}

const landing = (response: Response) => {
  expect(response.status).toBe(303)
  return Object.fromEntries(new URL(response.headers.get("location")!).searchParams)
}

const connect = async (person: { cookie: string }, github: FakeUser) => {
  const started = await call("POST", "/api/components/github/connect", person.cookie, {
    app: appId,
  })
  const cookie = withFlow(person.cookie, started)
  const { url } = (await started.json()) as { url: string }
  const { code, state } = fake.authorize(github, url)
  return landing(
    await call(
      "GET",
      `/api/components/github/oauth/callback/${appId}?code=${code}&state=${state}`,
      cookie,
    ),
  )
}

type Views = Record<string, { state: string; card?: { title: string } }>

const resolve = async (person: { cookie: string }, keys: ReadonlyArray<string>) => {
  const response = await call("POST", "/api/links/resolve", person.cookie, { keys })
  expect(response.status).toBe(200)
  return (await response.json()) as Views
}

/** Public repositories are keyed by id; private ones keep their name. */
const key = (repo: FakeRepo, number: number) =>
  `github:item:github.com/${repo.private ? `${repo.owner}/${repo.name}` : `@${repo.id}`}/issue/${number}`

const eventually = async <A>(check: () => Promise<A | undefined>, ms = 15_000) => {
  const until = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() > until) throw new Error("timed out waiting")
    await Bun.sleep(100)
  }
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "audit-github-server-"))
  fake = new FakeGitHub("github.com")
  octo = fake.user("octo")
  miaGitHub = fake.user("mia-gh")
  api = fake.repo("octo", "api")
  vault = fake.repo("octo", "vault", { private: true, collaborators: [octo, miaGitHub] })
  fake.item(api, { title: "Public crash" })
  fake.item(vault, {
    title: "PRIVATE-TITLE quarterly numbers",
    labels: [{ name: "PRIVATE-LABEL", color: "00ff00" }],
  })
  server = await startTestServer({ components: [await build()] })

  // The owner registers the app and installs it, as from the admin page.
  const started = await call("POST", "/api/components/github/apps", server.ownerCookie, {
    host: "github.com",
  })
  expect(started.status).toBe(200)
  const ownerFlow = withFlow(server.ownerCookie, started)
  const { url, manifest } = (await started.json()) as { url: string; manifest: string }
  const code = fake.createApp(manifest, "octo")
  appId = landing(
    await call(
      "GET",
      `/api/components/github/apps/created?code=${code}&state=${new URL(url).searchParams.get("state")}`,
      ownerFlow,
    ),
  ).registered!
  clientSecret = fake.app!.clientSecret
  const install = await call("POST", `/api/components/github/apps/${appId}/install`, ownerFlow)
  const { url: installUrl } = (await install.json()) as { url: string }
  const installed = fake.installAndAuthorize(octo, installUrl, [api, vault])
  expect(
    landing(
      await call(
        "GET",
        `/api/components/github/oauth/callback/${appId}?code=${installed.code}&state=${installed.state}&installation_id=${installed.installation}`,
        withFlow(ownerFlow, install),
      ),
    ),
  ).toEqual({ installed: String(installed.installation) })

  const add = async (name: string) => {
    const { person, cookie } = await server.addMember(name)
    return { userId: person.userId, cookie }
  }
  mia = await add("Mia")
  bo = await add("Bo")
  cy = await add("Cy")
  expect(await connect(mia, miaGitHub)).toEqual({ connected: appId })
  expect(await connect(bo, fake.user("bo-gh"))).toEqual({ connected: appId })

  // The owner writes both addresses in a public channel.
  const channel = (await (
    await call("POST", "/api/chat/channels", server.ownerCookie, {
      name: "general",
      kind: "public",
    })
  ).json()) as { id: string }
  const text = `Plan https://github.com/octo/vault/issues/1 and https://github.com/octo/api/issues/1`
  const posted = await call(
    "POST",
    `/api/chat/channels/${channel.id}/messages`,
    server.ownerCookie,
    {
      body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
    },
  )
  expect(posted.status).toBeLessThan(300)
}, 180_000)

afterAll(async () => {
  await server?.stop()
  fake?.stop()
  if (work !== undefined) await rm(work, { recursive: true, force: true })
})

test("the message's addresses are recorded by key, nothing else", async () => {
  const rows = await eventually(async () => {
    const found = await server.db.superuser.unsafe<
      Array<{ target_key: string; target_title: string | null }>
    >(
      `select target_key, target_title from public."references" where target_key like 'github:%' order by target_key`,
    )
    return found.length === 2 ? found : undefined
  })
  expect(rows.map((row) => row.target_key).toSorted()).toEqual(
    [key(api, 1), key(vault, 1)].toSorted(),
  )
  expect(rows.every((row) => row.target_title === null)).toBe(true)
})

test("people with different access asking at the same time each get their own answer", async () => {
  const keys = [key(vault, 1), key(api, 1)]
  const asks = Array.from({ length: 12 }, (_, index) => [mia, bo, cy][index % 3]!)
  const answers = await Promise.all(
    asks.map(async (person) => ({ person, views: await resolve(person, keys) })),
  )
  for (const { person, views } of answers) {
    expect(views[key(api, 1)]).toMatchObject({ state: "visible", card: { title: "Public crash" } })
    const own = views[key(vault, 1)]
    if (person === mia)
      expect(own).toMatchObject({
        state: "visible",
        card: { title: "PRIVATE-TITLE quarterly numbers" },
      })
    else if (person === bo) expect(own).toEqual({ state: "hidden" })
    else expect(own).toMatchObject({ state: "connect", path: "/x/github/connect?host=github.com" })
  }
})

const pick = async (person: { cookie: string }) => {
  const response = await call(
    "GET",
    "/api/links/search?component=github&link=item&q=quarterly",
    person.cookie,
  )
  expect(response.status).toBe(200)
  return ((await response.json()) as Array<{ card: { title: string } }>).map(
    (item) => item.card.title,
  )
}

test("the picker finds a private issue only for who sees it", async () => {
  expect(await pick(mia)).toEqual(["PRIVATE-TITLE quarterly numbers"])
  expect(await pick(bo)).toEqual([])
  expect(await pick(cy)).toEqual([])
})

test("more parallel requests than the pool has connections, while the token is renewed, all answer quickly", async () => {
  const { person, cookie } = await server.addMember("Dee")
  const dee = { userId: person.userId, cookie }
  const deeGitHub = fake.user("dee-gh")
  vault.collaborators.add(deeGitHub.id)
  // A token that lives a minute is due for renewal at once; renewed ones live eight hours.
  fake.userTokenSeconds = 60
  try {
    expect(await connect(dee, deeGitHub)).toEqual({ connected: appId })
  } finally {
    fake.userTokenSeconds = 8 * 60 * 60
  }
  const refreshes = fake.refreshes
  const started = Date.now()
  const found = await Promise.all(Array.from({ length: 30 }, () => pick(dee)))
  expect(Date.now() - started).toBeLessThan(5000)
  expect(found).toEqual(Array.from({ length: 30 }, () => ["PRIVATE-TITLE quarterly numbers"]))
  expect(fake.refreshes - refreshes).toBe(1)
})

test("access removed on GitHub hides the card right after the event", async () => {
  expect((await resolve(mia, [key(vault, 1)]))[key(vault, 1)]!.state).toBe("visible")
  vault.collaborators.delete(miaGitHub.id)
  const installation = fake.installationOf(vault)
  await fake.deliver("member", {
    action: "removed",
    installation: { id: installation },
    repository: fake.repoPayload(vault),
    member: { id: miaGitHub.id, login: miaGitHub.login },
  })
  await eventually(async () =>
    (await resolve(mia, [key(vault, 1)]))[key(vault, 1)]!.state === "hidden" ? true : undefined,
  )
  // And it stays hidden for Mia while Bo's answer never changed.
  expect((await resolve(bo, [key(vault, 1)]))[key(vault, 1)]).toEqual({ state: "hidden" })
})

test("nothing of a private item is stored outside the component, searched, exported or audited", async () => {
  for (const person of [{ cookie: server.ownerCookie }, mia, bo]) {
    const exported = await call("GET", "/api/me/export", person.cookie)
    expect(exported.status).toBe(200)
    expect(await exported.text()).not.toMatch(/PRIVATE-|ghu_|ghr_/)
    const searched = await call("GET", "/api/search?q=quarterly", person.cookie)
    expect(await searched.text()).not.toContain("PRIVATE-")
  }
  expect(await (await call("GET", "/api/trail", server.ownerCookie)).text()).not.toMatch(
    /PRIVATE-|ghu_|ghr_/,
  )
  const columns = await server.db.superuser.unsafe<Array<Record<string, string>>>(`
    select table_schema, table_name, column_name from information_schema.columns
    where table_schema not in ('pg_catalog', 'information_schema', 'component_github')
      and data_type in ('text', 'jsonb', 'json', 'character varying', 'tsvector', 'ARRAY', 'bytea')`)
  const found: Array<string> = []
  for (const { table_schema, table_name, column_name } of columns) {
    const [row] = await server.db.superuser.unsafe<Array<{ n: number }>>(
      `select count(*)::int as n from "${table_schema}"."${table_name}"
       where "${column_name}"::text ~* '(private-title|private-label|quarterly numbers)'`,
    )
    if ((row?.n ?? 0) > 0) found.push(`${table_schema}.${table_name}.${column_name}`)
  }
  expect(found).toEqual([])
  // The app's secrets and people's tokens are only in the sealed secrets, anywhere.
  const everywhere = await server.db.superuser.unsafe<Array<Record<string, string>>>(`
    select table_schema, table_name, column_name from information_schema.columns
    where table_schema not in ('pg_catalog', 'information_schema')
      and data_type in ('text', 'jsonb', 'json', 'character varying', 'ARRAY')`)
  const secrets: Array<string> = []
  for (const { table_schema, table_name, column_name } of everywhere) {
    const [row] = await server.db.superuser.unsafe<Array<{ n: number }>>(
      `select count(*)::int as n from "${table_schema}"."${table_name}"
       where position($1 in "${column_name}"::text) > 0 or "${column_name}"::text ~ 'gh[usr]_[0-9a-f]{32}'`,
      [clientSecret],
    )
    if ((row?.n ?? 0) > 0) secrets.push(`${table_schema}.${table_name}.${column_name}`)
  }
  expect(secrets).toEqual([])
})
