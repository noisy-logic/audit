/**
 * People's own GitHub accounts: tokens sealed per person, refreshed under a lock (GitHub's
 * refresh tokens work once, so concurrent refreshes must not race), revoked at GitHub on
 * disconnect, on deactivation and on deletion, and forgotten when the person revokes the app on
 * GitHub.
 */
import { afterEach, beforeEach, expect, test } from "bun:test"
import type { ComponentUser } from "@audit/component-sdk/server"
import { FakeGitHub, type FakeRepo, type FakeUser } from "./support/fake-github.ts"
import { connect, json, makeHost, member, setUp, type TestHost } from "./support/host.ts"

let fake: FakeGitHub
let host: TestHost
let stop: () => Promise<void>
let vault: FakeRepo
let appId: string
let mia: ComponentUser
let miaGitHub: FakeUser
const address = "https://github.com/octo/vault/issues/1"

beforeEach(async () => {
  fake = new FakeGitHub("github.com")
  ;({ host, stop } = await makeHost(fake, {
    tokenSkewMs: 0,
    visibilityMs: 0,
    cardWithoutEventsMs: 0,
  }))
  const octo = fake.user("octo")
  miaGitHub = fake.user("mia-gh")
  vault = fake.repo("octo", "vault", { private: true, collaborators: [octo, miaGitHub] })
  fake.item(vault, { title: "Private plan" })
  ;({ appId } = await setUp(host, fake, octo, [vault]))
  mia = member("Mia")
  host.people.add(mia)
})

afterEach(async () => {
  await stop?.()
  await host?.close()
  fake?.stop()
})

const view = async (user: ComponentUser) => {
  const key = host.linkKey(address)!
  return (await host.resolveLinks(user.id, [key]))[key]!
}

/** Makes the person's stored token look expired, as eight hours later. */
const expire = (user: ComponentUser) => {
  const name = `${user.id}:token.${appId}`
  const tokens = JSON.parse(host.userSecretValues.get(name)!) as Record<string, unknown>
  host.userSecretValues.set(name, JSON.stringify({ ...tokens, expiresAt: Date.now() - 1000 }))
}

const tokensOf = (user: FakeUser) =>
  [...fake.userTokens.values()].filter((token) => token.user === user.id)

test("the token is sealed for the person, not stored in the component's tables", async () => {
  expect(await connect(host, fake, mia, miaGitHub, appId)).toEqual({
    path: "/x/github/connect",
    query: { connected: appId },
  })
  const sealed = host.userSecretValues.get(`${mia.id}:token.${appId}`)!
  const access = (JSON.parse(sealed) as { access: string }).access
  expect(fake.userTokens.get(access)?.user).toBe(miaGitHub.id)
  const tables = await host.sql.unsafe(
    "select table_name from information_schema.tables where table_schema = current_schema()",
  )
  for (const { table_name } of tables as Array<{ table_name: string }>) {
    const found = await host.sql.unsafe(
      `select 1 from "${table_name}" t where row_to_json(t)::text like '%' || $1 || '%'`,
      [access],
    )
    expect(found).toHaveLength(0)
  }
  const me = await json<{ accounts: Array<{ login: string; host: string }> }>(
    await host.call(mia, "GET", "/me"),
  )
  expect(me.accounts).toEqual([expect.objectContaining({ login: "mia-gh", host: "github.com" })])
})

test("one GitHub account links to one person", async () => {
  await connect(host, fake, mia, miaGitHub, appId)
  const bo = member("Bo")
  host.people.add(bo)
  expect(await connect(host, fake, bo, miaGitHub, appId)).toEqual({
    path: "/x/github/connect",
    query: { error: "taken" },
  })
})

test("concurrent requests with an expired token refresh it once, and all of them see the card", async () => {
  await connect(host, fake, mia, miaGitHub, appId)
  expire(mia)
  const views = await Promise.all(Array.from({ length: 6 }, () => view(mia)))
  expect(views.map((one) => one.state)).toEqual(Array(6).fill("visible"))
  expect(fake.refreshes).toBe(1)
  // A refresh token is used once; the stored one is the new one and keeps working.
  expire(mia)
  expect((await view(mia)).state).toBe("visible")
  expect(fake.refreshes).toBe(2)
})

test("a refresh in flight while the person links another GitHub account never stores the old account's tokens", async () => {
  await connect(host, fake, mia, miaGitHub, appId)
  expire(mia)
  const atGitHub = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  fake.gate = (path) => {
    if (path !== "/login/oauth/access_token") return undefined
    fake.gate = null
    atGitHub.resolve()
    return held.promise
  }
  const viewing = view(mia)
  await atGitHub.promise
  const altGitHub = fake.user("mia-alt")
  vault.collaborators.add(altGitHub.id)
  const relinking = connect(host, fake, mia, altGitHub, appId)
  // Nothing tells when the reconnect reached its store step: give it real time to get there
  // while the refresh is held at GitHub.
  await Bun.sleep(200)
  held.resolve()
  await Promise.all([viewing, relinking])
  const sealed = JSON.parse(host.userSecretValues.get(`${mia.id}:token.${appId}`)!) as {
    access: string
  }
  expect(fake.userTokens.get(sealed.access)?.user).toBe(altGitHub.id)
  // The grant of the account linked before is revoked at GitHub.
  expect(tokensOf(miaGitHub)).toHaveLength(0)
})

test("a refresh GitHub refuses forgets the account: the person connects again", async () => {
  await connect(host, fake, mia, miaGitHub, appId)
  for (const token of fake.refreshTokens.values()) token.used = true
  expire(mia)
  expect(await view(mia)).toMatchObject({ state: "connect" })
  expect(await host.sql.unsafe("select 1 from accounts where user_id = $1", [mia.id])).toHaveLength(
    0,
  )
  expect(host.userSecretValues.has(`${mia.id}:token.${appId}`)).toBe(false)
})

test("disconnecting revokes the grant at GitHub", async () => {
  await connect(host, fake, mia, miaGitHub, appId)
  expect((await view(mia)).state).toBe("visible")
  expect((await host.call(mia, "DELETE", `/accounts/${appId}`)).status).toBe(204)
  expect(tokensOf(miaGitHub)).toHaveLength(0)
  expect(await view(mia)).toMatchObject({ state: "connect" })
  expect(host.secretValues.has(`revoke.${appId}.${mia.id}`)).toBe(false)
  expect(host.invalidations).toContainEqual({ link: "item", viewer: mia.id, keys: null })
})

test("disconnecting after the token expired still revokes the grant: it is renewed first", async () => {
  await connect(host, fake, mia, miaGitHub, appId)
  expire(mia)
  for (const token of fake.userTokens.values()) token.expiresAt = Date.now() - 1000
  expect((await host.call(mia, "DELETE", `/accounts/${appId}`)).status).toBe(204)
  expect(tokensOf(miaGitHub)).toHaveLength(0)
  expect(
    [...fake.refreshTokens.values()].filter((token) => token.user === miaGitHub.id && !token.used),
  ).toHaveLength(0)
})

test("a revocation GitHub could not take is kept and done by a later sync", async () => {
  await connect(host, fake, mia, miaGitHub, appId)
  fake.failing = /^\/applications\//
  expect((await host.call(mia, "DELETE", `/accounts/${appId}`)).status).toBe(204)
  expect(tokensOf(miaGitHub)).toHaveLength(1)
  expect(host.secretValues.has(`revoke.${appId}.${mia.id}`)).toBe(true)
  fake.failing = null
  await host.jobs.enqueue("sync", {})
  await host.runJobs()
  expect(tokensOf(miaGitHub)).toHaveLength(0)
  expect(host.secretValues.has(`revoke.${appId}.${mia.id}`)).toBe(false)
})

test.each(["deactivated", "deleted"])(
  "a person %s loses the grant at GitHub and everything linked here",
  async () => {
    await connect(host, fake, mia, miaGitHub, appId)
    expect((await view(mia)).state).toBe("visible")
    host.people.remove(mia.id)
    await host.emit({
      type: "MembersChanged",
      entityId: null,
      projectId: null,
      actorId: null,
      data: { userId: mia.id },
    })
    expect(tokensOf(miaGitHub)).toHaveLength(0)
    expect(
      await host.sql.unsafe("select 1 from accounts where user_id = $1", [mia.id]),
    ).toHaveLength(0)
    expect(
      await host.sql.unsafe("select 1 from visibility where user_id = $1", [mia.id]),
    ).toHaveLength(0)
    expect(host.secretValues.has(`revoke.${appId}.${mia.id}`)).toBe(false)
    expect(host.userSecretValues.has(`${mia.id}:token.${appId}`)).toBe(false)
  },
)

test("revoking the app on GitHub forgets the account here", async () => {
  await connect(host, fake, mia, miaGitHub, appId)
  await fake.deliver("github_app_authorization", {
    action: "revoked",
    sender: { id: miaGitHub.id, login: miaGitHub.login },
  })
  await host.runJobs()
  expect(await host.sql.unsafe("select 1 from accounts where user_id = $1", [mia.id])).toHaveLength(
    0,
  )
  expect(await view(mia)).toMatchObject({ state: "connect" })
})

test("who may connect follows the workspace's setting", async () => {
  const guest = member("Gus", "guest")
  host.people.add(guest)
  expect((await host.call(guest, "POST", "/connect", { body: { app: appId } })).status).toBe(403)
  // The apps' ids are in their webhook addresses: only people who may connect see them.
  expect(await json(await host.call(guest, "GET", "/me"))).toMatchObject({
    mayConnect: false,
    apps: [],
  })
  expect(await json(await host.call(mia, "GET", "/me"))).toMatchObject({
    mayConnect: true,
    apps: [{ id: appId }],
  })
  await host.changeSettings({ scope: "workspace" }, { connect_policy: "admins" })
  expect((await host.call(mia, "POST", "/connect", { body: { app: appId } })).status).toBe(403)
  await host.changeSettings({ scope: "workspace" }, { connect_policy: "everyone" })
  expect((await host.call(guest, "POST", "/connect", { body: { app: appId } })).status).toBe(200)
})
