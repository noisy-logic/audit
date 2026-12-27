/**
 * Setting GitHub up from the admin page, on github.com and on an Enterprise Server: the manifest
 * flow and its state, the app's secrets, installations confirmed through the admin's own token,
 * several installations and removing one.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { FakeGitHub } from "./support/fake-github.ts"
import {
  connect,
  cookieOf,
  json,
  landing,
  makeHost,
  member,
  setUp,
  type TestHost,
} from "./support/host.ts"

let fake: FakeGitHub
let host: TestHost
let stop: () => Promise<void>

afterEach(async () => {
  await stop?.()
  await host?.close()
  fake?.stop()
})

const start = async (name: string) => {
  fake = new FakeGitHub(name)
  ;({ host, stop } = await makeHost(fake))
}

describe.each(["github.com", "ghe.test"])("on %s", (name) => {
  test("an admin registers the app and installs it; its secrets are sealed", async () => {
    await start(name)
    const octo = fake.user("octo")
    const repo = fake.repo("octo", "api")
    const setup = await setUp(host, fake, octo, [repo])
    // The key, client secret and webhook secret are in the host's sealed secrets only.
    expect(host.secretValues.get(`app.${setup.appId}.pem`)).toBe(fake.app!.pem)
    expect(host.secretValues.get(`app.${setup.appId}.webhook_secret`)).toBe(fake.app!.webhookSecret)
    const leaked = await host.sql.unsafe(
      "select 1 from apps where row_to_json(apps)::text like '%' || $1 || '%'",
      [fake.app!.clientSecret],
    )
    expect(leaked).toHaveLength(0)
    const admin = await json<{
      apps: Array<{ host: string; installations: Array<{ account: string; confirmed: boolean }> }>
    }>(await host.call(setup.admin, "GET", "/admin"))
    expect(admin.apps).toEqual([
      expect.objectContaining({
        host: name,
        installations: [expect.objectContaining({ account: "octo", confirmed: true })],
      }),
    ])
    // The API calls went to the right shape of host.
    const paths = fake.calls.map((call) => call.path)
    expect(paths).toContain(
      name === "github.com"
        ? "api.github.com/installation/repositories?per_page=100"
        : "ghe.test/api/v3/installation/repositories?per_page=100",
    )
    expect(host.trailEntries.map((entry) => entry.action)).toEqual(
      expect.arrayContaining(["app.registered", "account.connected", "installation.confirmed"]),
    )
  })
})

test("the manifest asks for read-only permissions and points at this server", async () => {
  await start("github.com")
  const admin = member("Ada", "admin")
  host.people.add(admin)
  const started = await host.call(admin, "POST", "/apps", {
    body: { host: "github.com", owner: "acme" },
  })
  const cookie = cookieOf(started)
  const { url, manifest } = await json<{ url: string; manifest: string }>(started)
  const state = new URL(url).searchParams.get("state")!
  // The page the browser opens posts the manifest to GitHub, and may post nowhere else.
  const page = await host.call(admin, "GET", `/apps/form?state=${state}`, { headers: { cookie } })
  expect(page.headers.get("content-security-policy")).toStartWith(
    "default-src 'none'; script-src 'nonce-",
  )
  expect(page.headers.get("content-security-policy")).toContain("form-action https://github.com;")
  const html = await page.text()
  expect(html).toContain(
    `action="https://github.com/organizations/acme/settings/apps/new?state=${state}"`,
  )
  expect(html).toContain(`value="${manifest.replace(/"/g, "&#34;")}"`)
  // Not for another admin, nor in another browser.
  const other = member("Bo", "admin")
  host.people.add(other)
  expect(
    (await host.call(other, "GET", `/apps/form?state=${state}`, { headers: { cookie } })).status,
  ).toBe(303)
  expect((await host.call(admin, "GET", `/apps/form?state=${state}`)).status).toBe(303)
  const parsed = JSON.parse(manifest) as {
    default_permissions: Record<string, string>
    hook_attributes: { url: string }
    redirect_url: string
    public: boolean
  }
  expect(new Set(Object.values(parsed.default_permissions))).toEqual(new Set(["read"]))
  expect(parsed.hook_attributes.url).toStartWith("https://app.example.test/hooks/github/webhook/")
  expect(parsed.redirect_url).toBe("https://app.example.test/api/components/github/apps/created")
  expect(parsed.public).toBe(false)
})

test("the state is bound to the admin and their browser, and used once", async () => {
  await start("github.com")
  const octo = fake.user("octo")
  const admin = member("Ada", "admin")
  const other = member("Bo", "admin")
  host.people.add(admin)
  host.people.add(other)
  const started = await host.call(admin, "POST", "/apps", { body: { host: "github.com" } })
  const cookie = cookieOf(started)
  const { url, manifest } = await json<{ url: string; manifest: string }>(started)
  const state = new URL(url).searchParams.get("state")!
  const code = fake.createApp(manifest, octo.login)
  // Another admin following the link, even with a cookie of their own: refused, and the state is spent.
  const elsewhere = cookieOf(
    await host.call(other, "POST", "/apps", { body: { host: "github.com" } }),
  )
  expect(
    landing(
      await host.call(other, "GET", `/apps/created?code=${code}&state=${state}`, {
        headers: { cookie: elsewhere },
      }),
    ).query,
  ).toEqual({ error: "state" })
  expect(
    landing(
      await host.call(admin, "GET", `/apps/created?code=${code}&state=${state}`, {
        headers: { cookie },
      }),
    ).query,
  ).toEqual({ error: "state" })
  // A fresh state in another browser of the same admin is refused too.
  const again = await json<{ url: string }>(
    await host.call(admin, "POST", "/apps", { body: { host: "github.com" } }),
  )
  const fresh = new URL(again.url).searchParams.get("state")!
  expect(
    landing(
      await host.call(admin, "GET", `/apps/created?code=${code}&state=${fresh}`, {
        headers: { cookie: "audit_github_flow=someone-else" },
      }),
    ).query,
  ).toEqual({ error: "state" })
  expect(await host.sql.unsafe("select 1 from apps")).toHaveLength(0)
})

test("a state started for one app is refused at another app's callback, before the code goes anywhere", async () => {
  await start("github.com")
  const octo = fake.user("octo")
  const setup = await setUp(host, fake, octo, [fake.repo("octo", "api")])
  const mia = member("Mia")
  host.people.add(mia)
  const started = await host.call(mia, "POST", "/connect", { body: { app: setup.appId } })
  const cookie = cookieOf(started)
  const { url } = await json<{ url: string }>(started)
  expect(new URL(url).searchParams.get("redirect_uri")).toBe(
    `https://app.example.test/api/components/github/oauth/callback/${setup.appId}`,
  )
  const { code, state } = fake.authorize(fake.user("mia-gh"), url)
  const exchanges = () =>
    fake.calls.filter((call) => call.path.endsWith("/login/oauth/access_token")).length
  const before = exchanges()
  const elsewhere = landing(
    await host.call(
      mia,
      "GET",
      `/oauth/callback/${crypto.randomUUID()}?code=${code}&state=${state}`,
      {
        headers: { cookie },
      },
    ),
  )
  expect(elsewhere.query).toEqual({ error: "state" })
  expect(exchanges()).toBe(before)
})

test("members cannot set GitHub up", async () => {
  await start("github.com")
  const mia = member("Mia")
  host.people.add(mia)
  expect((await host.call(mia, "POST", "/apps", { body: { host: "github.com" } })).status).toBe(403)
  expect((await host.call(mia, "GET", "/admin")).status).toBe(403)
})

test("a forged installation id is refused; an installation GitHub announced counts once an admin's token confirms it", async () => {
  await start("github.com")
  const octo = fake.user("octo", ["acme"])
  const repo = fake.repo("octo", "api")
  const setup = await setUp(host, fake, octo, [repo])
  // Someone else's installation, named in a forged redirect.
  const stranger = fake.user("mallory")
  const theirs = fake.install(stranger, [fake.repo("mallory", "secret", { private: true })])
  const install = await json<{ url: string }>(
    await host.call(setup.admin, "POST", `/apps/${setup.appId}/install`, {
      headers: { cookie: setup.adminCookie },
    }),
  )
  const forged = fake.installAndAuthorize(octo, install.url, [])
  const refused = landing(
    await host.call(
      setup.admin,
      "GET",
      `/oauth/callback/${setup.appId}?code=${forged.code}&state=${forged.state}&installation_id=${theirs}`,
      {
        headers: { cookie: setup.adminCookie },
      },
    ),
  )
  expect(refused.query).toEqual({ error: "installation" })
  expect(
    await host.sql.unsafe(
      "select id from installations where id = $1 and confirmed_at is not null",
      [theirs],
    ),
  ).toHaveLength(0)

  // An installation on the acme organization, made on GitHub: the webhook records it as pending.
  const orgRepo = fake.repo("acme", "web", { private: true, collaborators: [octo] })
  const acme = fake.install({ login: "acme", org: true }, [orgRepo])
  await fake.deliver("installation", {
    action: "created",
    installation: { id: acme },
    sender: { id: octo.id },
  })
  await host.runJobs()
  const pending = await json<{
    apps: Array<{ installations: Array<{ id: number; confirmed: boolean }> }>
  }>(await host.call(setup.admin, "GET", "/admin"))
  expect(pending.apps[0]!.installations).toContainEqual(
    expect.objectContaining({ id: acme, confirmed: false }),
  )
  expect(
    (await host.call(setup.admin, "POST", `/apps/${setup.appId}/installations/${acme}/confirm`))
      .status,
  ).toBe(200)
  expect(
    (await host.call(setup.admin, "POST", `/apps/${setup.appId}/installations/${theirs}/confirm`))
      .status,
  ).toBe(403)

  // Two installations; removing one leaves the other.
  const after = await json<{
    apps: Array<{ installations: Array<{ id: number; confirmed: boolean }> }>
  }>(await host.call(setup.admin, "GET", "/admin"))
  expect(
    after.apps[0]!.installations.filter((item) => item.confirmed)
      .map((item) => item.id)
      .toSorted(),
  ).toEqual([setup.installation, acme].toSorted())
  expect(
    (await host.call(setup.admin, "DELETE", `/apps/${setup.appId}/installations/${acme}`)).status,
  ).toBe(204)
  const left = await json<{ apps: Array<{ installations: Array<{ id: number }> }> }>(
    await host.call(setup.admin, "GET", "/admin"),
  )
  expect(left.apps[0]!.installations.map((item) => item.id)).toEqual([setup.installation])
  const orphan = await host.sql.unsafe("select installation from repositories where id = $1", [
    orgRepo.id,
  ])
  expect(orphan).toEqual([{ installation: null }])
})

test("installations on accounts that are not allowed are refused", async () => {
  await start("github.com")
  const octo = fake.user("octo", ["acme"])
  const setup = await setUp(host, fake, octo, [fake.repo("octo", "api")])
  await host.changeSettings({ scope: "workspace" }, { allowed_owners: "octo" })
  const acme = fake.install({ login: "acme", org: true }, [fake.repo("acme", "web")])
  const answer = await host.call(
    setup.admin,
    "POST",
    `/apps/${setup.appId}/installations/${acme}/confirm`,
  )
  expect(answer.status).toBe(403)
  expect(await answer.json()).toEqual({ message: "Installations on acme are not allowed here" })
})

test("settings tightened later apply to what was linked and confirmed before", async () => {
  await start("github.com")
  const octo = fake.user("octo")
  const api = fake.repo("octo", "api")
  const vault = fake.repo("octo", "vault", { private: true, collaborators: [octo] })
  fake.item(api, { title: "Public bug" })
  fake.item(vault, { title: "Private plan" })
  const setup = await setUp(host, fake, octo, [api, vault])
  const mia = member("Mia")
  host.people.add(mia)
  const miaGitHub = fake.user("mia-gh")
  vault.collaborators.add(miaGitHub.id)
  await connect(host, fake, mia, miaGitHub, setup.appId)
  const view = async (address: string) => {
    const key = host.linkKey(address)!
    return (await host.resolveLinks(mia.id, [key]))[key]!
  }
  expect(await view("https://github.com/octo/vault/issues/1")).toMatchObject({ state: "visible" })
  // Only admins may connect now: Mia's linked account no longer reads anything for her.
  await host.changeSettings({ scope: "workspace" }, { connect_policy: "admins" })
  const before = fake.calls.length
  expect(await view("https://github.com/octo/vault/issues/1")).toEqual({ state: "hidden" })
  expect(fake.calls.length).toBe(before)
  // Nor once she is a guest under the default setting.
  await host.changeSettings({ scope: "workspace" }, { connect_policy: "members" })
  host.people.add({ ...mia, role: "guest" })
  expect(await view("https://github.com/octo/vault/issues/1")).toEqual({ state: "hidden" })
  // The installation's account is no longer allowed: its token reads nothing, not even public things.
  await host.changeSettings({ scope: "workspace" }, { allowed_owners: "acme" })
  expect(await view("https://github.com/octo/api/issues/1")).toEqual({ state: "hidden" })
  expect(fake.calls.length).toBe(before)
})

test("an app on an Enterprise host no longer configured asks GitHub for nothing", async () => {
  await start("ghe.test")
  const octo = fake.user("octo")
  await setUp(host, fake, octo, [fake.repo("octo", "api")])
  await host.changeSettings({ scope: "workspace" }, { enterprise_hosts: "" })
  const before = fake.calls.length
  await host.jobs.enqueue("sync", {})
  await host.runJobs()
  expect(fake.calls.slice(before)).toEqual([])
})
