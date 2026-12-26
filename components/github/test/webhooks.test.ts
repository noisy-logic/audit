/**
 * Webhooks and the ways around them: signatures over the raw body, deduplication of replays and
 * redeliveries, refetching instead of trusting payloads (so order does not matter), visibility
 * dropped on membership, repository and installation events, deliveries lost on the way read
 * back from the delivery log, and polling when the log cannot be read either.
 */
import { afterEach, beforeEach, expect, test } from "bun:test"
import type { ComponentUser, LinkProvider } from "@audit/component-sdk/server"
import { FakeGitHub, type FakeItem, type FakeRepo, type FakeUser } from "./support/fake-github.ts"
import {
  connect,
  json,
  makeHost,
  member,
  setUp,
  type Setup,
  type TestHost,
} from "./support/host.ts"

let fake: FakeGitHub
let host: TestHost
let stop: () => Promise<void>
let setup: Setup
let api: FakeRepo
let vault: FakeRepo
let bug: FakeItem
let mia: ComponentUser
let miaGitHub: FakeUser
let installation: number
let provider: () => LinkProvider

beforeEach(async () => {
  fake = new FakeGitHub("github.com")
  ;({ host, stop, provider } = await makeHost(fake))
  const octo = fake.user("octo")
  miaGitHub = fake.user("mia-gh")
  api = fake.repo("octo", "api")
  vault = fake.repo("octo", "vault", { private: true, collaborators: [octo, miaGitHub] })
  bug = fake.item(api, { title: "Crash on start" })
  fake.item(vault, { title: "Private plan" })
  setup = await setUp(host, fake, octo, [api, vault])
  installation = setup.installation
  mia = member("Mia")
  host.people.add(mia)
  await connect(host, fake, mia, miaGitHub, setup.appId)
})

afterEach(async () => {
  await stop?.()
  await host?.close()
  fake?.stop()
})

const view = async (address: string, user: ComponentUser = mia) => {
  const key = host.linkKey(address)!
  return (await host.resolveLinks(user.id, [key]))[key]!
}

const issuePayload = (repo: FakeRepo, item: FakeItem, action: string) => ({
  action,
  installation: { id: installation },
  repository: fake.repoPayload(repo),
  issue: { number: item.number, title: item.title, state: item.state.toLowerCase() },
})

const deliveries = () =>
  host.sql.unsafe(
    "select id, source, processed_at is not null as done from deliveries order by received_at",
  )

const sync = async () => {
  await host.jobs.enqueue("sync", {})
  await host.runJobs()
}

/** A body that never ends until told, and tells when someone starts reading it. */
const endless = () => {
  let started = false
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  const read = Promise.withResolvers<void>()
  const body = new ReadableStream<Uint8Array>(
    {
      start: (given) => {
        controller = given
      },
      pull: () => {
        started = true
        read.resolve()
      },
    },
    // Nothing is pulled before a reader asks.
    { highWaterMark: 0 },
  )
  return { body, read: read.promise, started: () => started, end: () => controller!.close() }
}

const signed = (signature: string | null) => ({
  "x-github-delivery": crypto.randomUUID(),
  "x-github-event": "issues",
  ...(signature === null ? {} : { "x-hub-signature-256": signature }),
})

test("a webhook signed with another secret, or not at all, is refused before it is read", async () => {
  const body = JSON.stringify(issuePayload(api, bug, "closed"))
  expect((await fake.post(crypto.randomUUID(), "issues", body, "not-the-secret")).status).toBe(401)
  // Without a signature, or with one that cannot be one, the body is never read.
  for (const signature of [null, "sha256=xyz", `sha1=${"0".repeat(40)}`]) {
    const stalled = endless()
    const refused = await host.callHook("POST", `/webhook/${setup.appId}`, {
      method: "POST",
      headers: signed(signature),
      body: stalled.body,
    })
    expect(refused.status).toBe(401)
    expect(stalled.started()).toBe(false)
  }
  // A correct signature over a body that is not JSON: refused after verifying.
  expect((await fake.post(crypto.randomUUID(), "issues", "{not json")).status).toBe(400)
  expect(await deliveries()).toEqual([])
})

test("only a few webhook bodies are read at once; the rest wait in the delivery log", async () => {
  const stalled = Array.from({ length: 4 }, () => endless())
  const reading = stalled.map((one) =>
    host.callHook("POST", `/webhook/${setup.appId}`, {
      method: "POST",
      headers: signed(`sha256=${"0".repeat(64)}`),
      body: one.body,
    }),
  )
  await Promise.all(stalled.map((one) => one.read))
  const busy = await host.callHook("POST", `/webhook/${setup.appId}`, {
    method: "POST",
    headers: signed(`sha256=${"0".repeat(64)}`),
    body: "{}",
  })
  expect(busy.status).toBe(503)
  for (const one of stalled) one.end()
  expect((await Promise.all(reading)).map((response) => response.status)).toEqual([
    401, 401, 401, 401,
  ])
  // Read again once those are done.
  await fake.deliver("issues", issuePayload(api, bug, "closed"))
  expect(fake.log[0]!.status_code).toBe(202)
})

/** Holds GitHub's answers on `path` until released; `reached` once one is held. */
const hold = (path: string) => {
  const reached = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  fake.gate = (given) => {
    if (given !== path) return undefined
    reached.resolve()
    return held.promise
  }
  return { reached: reached.promise, release: () => held.resolve() }
}

test("a cancelled job stops its requests to GitHub at once: delivery handling and the lookup", async () => {
  const recheck = hold(`/repositories/${api.id}`)
  await fake.deliver("repository", {
    action: "renamed",
    installation: { id: installation },
    repository: fake.repoPayload(api),
  })
  const handling = host.runJobs()
  await recheck.reached
  host.abortJobs()
  await handling
  recheck.release()
  // Retried later, as any delivery that failed.
  expect(await deliveries()).toEqual([expect.objectContaining({ done: false })])

  const elsewhere = fake.repo("someone", "lib")
  const lookup = hold("/repos/someone/lib")
  const bo = member("Bo")
  host.people.add(bo)
  expect(await view("https://github.com/someone/lib", bo)).toMatchObject({ state: "connect" })
  const looking = host.runJobs({ ignoreDelay: true })
  await lookup.reached
  host.abortJobs()
  await looking
  lookup.release()
  expect(await host.sql.unsafe("select 1 from repositories where id = $1", [elsewhere.id])).toEqual(
    [],
  )
})

test("a cancelled job stops the requests tracking makes for a delivery too", async () => {
  // Every changed item is read for task keys in its text.
  const suggest = hold(`/repositories/${api.id}/issues/${bug.number}`)
  await fake.deliver("issues", issuePayload(api, bug, "edited"))
  const handling = host.runJobs()
  await suggest.reached
  host.abortJobs()
  await handling
  suggest.release()
  expect(await deliveries()).toEqual([expect.objectContaining({ done: false })])
})

test("a delivery is handled once: replays under the same id are dropped", async () => {
  expect(await view("https://github.com/octo/api/issues/1")).toMatchObject({
    card: { status: { label: "Open" } },
  })
  fake.touch(bug, { state: "CLOSED", stateReason: "COMPLETED" })
  const guid = await fake.deliver("issues", issuePayload(api, bug, "closed"))
  const body = JSON.stringify(fake.log[0]!.payload)
  expect(await fake.redeliver(guid)).toBe(202)
  expect(await deliveries()).toHaveLength(1)
  // The same body under a new id is another delivery: it only fetches the card again.
  expect((await fake.post(crypto.randomUUID(), "issues", body)).status).toBe(202)
  expect(await deliveries()).toHaveLength(2)
  await host.runJobs()
  expect(await view("https://github.com/octo/api/issues/1")).toMatchObject({
    card: { status: { label: "Closed as completed" } },
  })
  expect(host.invalidations).toContainEqual({
    link: "item",
    viewer: null,
    keys: [host.linkKey("https://github.com/octo/api/issues/1")!.split(":").slice(2).join(":")],
  })
})

test("order does not matter: an old event arriving last still leaves the card as GitHub has it now", async () => {
  await view("https://github.com/octo/api/issues/1")
  const reopened = issuePayload(api, bug, "reopened")
  fake.touch(bug, { state: "CLOSED", stateReason: "NOT_PLANNED" })
  await fake.deliver("issues", issuePayload(api, bug, "closed"))
  await fake.deliver("issues", reopened)
  await host.runJobs()
  expect(await view("https://github.com/octo/api/issues/1")).toMatchObject({
    card: { status: { label: "Closed as not planned" } },
  })
})

test("a delivery lost on the way is read back from the delivery log", async () => {
  await view("https://github.com/octo/api/issues/1")
  fake.touch(bug, { title: "Crash on start (fixed)" })
  const guid = await fake.deliver("issues", issuePayload(api, bug, "edited"), { lost: true })
  expect(await deliveries()).toEqual([])
  await sync()
  expect(await deliveries()).toEqual([{ id: guid, source: "log", done: true }])
  expect(await view("https://github.com/octo/api/issues/1")).toMatchObject({
    card: { title: "Crash on start (fixed)" },
  })
  // Read again, the log adds nothing.
  await sync()
  expect(await deliveries()).toHaveLength(1)
})

test("the admin sees how events arrive: webhooks, the delivery log, or polling", async () => {
  const mode = async () =>
    (
      await json<{ apps: Array<{ events: { mode: string; healthy: boolean } }> }>(
        await host.call(setup.admin, "GET", "/admin"),
      )
    ).apps[0]!.events
  await fake.deliver("ping", { zen: "Keep it logically awesome." })
  expect(await mode()).toMatchObject({ mode: "webhooks", healthy: true })

  // GitHub cannot reach this server any more; events come through the log.
  await host.sql.unsafe("update apps set last_webhook_at = null")
  fake.reachable = false
  await fake.deliver("issues", issuePayload(api, bug, "edited"))
  await sync()
  expect(await mode()).toMatchObject({ mode: "delivery_log", healthy: true })

  // Neither: the repositories cards point at are polled.
  await view("https://github.com/octo/api/issues/1")
  fake.logWorks = false
  await host.sql.unsafe("update apps set last_log_at = null, last_log_status = null")
  await sync()
  expect(await mode()).toMatchObject({ mode: "polling", healthy: true })
  fake.touch(bug, { title: "Seen by polling" })
  await sync()
  expect(await view("https://github.com/octo/api/issues/1")).toMatchObject({
    card: { title: "Seen by polling" },
  })
  // Nothing changed since: conditional requests answer 304.
  const before = fake.notModified
  await sync()
  expect(fake.notModified).toBeGreaterThan(before)
})

test("removing someone from a private repository hides its cards from them at once", async () => {
  const address = "https://github.com/octo/vault/issues/1"
  expect(await view(address)).toMatchObject({ state: "visible" })
  vault.collaborators.delete(miaGitHub.id)
  await fake.deliver("member", {
    action: "removed",
    installation: { id: installation },
    repository: fake.repoPayload(vault),
    member: { id: miaGitHub.id, login: miaGitHub.login },
  })
  await host.runJobs()
  expect(host.invalidations).toContainEqual({ link: "item", viewer: "*", keys: null })
  expect(await view(address)).toEqual({ state: "hidden" })
})

test("a repository made private stops showing to people who are not in it", async () => {
  const bo = member("Bo")
  host.people.add(bo)
  const address = "https://github.com/octo/api/issues/1"
  expect(await view(address, bo)).toMatchObject({ state: "visible" })
  api.private = true
  await fake.deliver("repository", {
    action: "privatized",
    installation: { id: installation },
    repository: fake.repoPayload(api),
  })
  await host.runJobs()
  expect(await view(address, bo)).toMatchObject({ state: "connect" })
})

test("a repository event closes the repository before GitHub is asked, and is retried until GitHub answers", async () => {
  const bo = member("Bo")
  host.people.add(bo)
  const address = "https://github.com/octo/api/issues/1"
  expect(await view(address, bo)).toMatchObject({ state: "visible" })
  api.private = true
  fake.failing = /^\/repositories\//
  await fake.deliver("repository", {
    action: "privatized",
    installation: { id: installation },
    repository: fake.repoPayload(api),
  })
  await host.runJobs()
  expect(await view(address, bo)).toMatchObject({ state: "connect" })
  // GitHub keeps failing: the event is never given up.
  for (let round = 0; round < 8; round++) {
    await host.sql.unsafe("update deliveries set retry_at = null")
    await sync()
  }
  expect(
    await host.sql.unsafe(
      "select attempts, processed_at from deliveries where event = 'repository'",
    ),
  ).toEqual([{ attempts: 9, processed_at: null }])
  // Made public again meanwhile: once GitHub answers, the repository opens again.
  api.private = false
  fake.failing = null
  await host.sql.unsafe("update deliveries set retry_at = null")
  await sync()
  expect(await view(address, bo)).toMatchObject({ state: "visible" })
})

test("one failing delivery does not hold up the deliveries behind it", async () => {
  const address = "https://github.com/octo/vault/issues/1"
  expect(await view(address)).toMatchObject({ state: "visible" })
  fake.failing = new RegExp(`^/repositories/${api.id}$`)
  await fake.deliver("repository", {
    action: "renamed",
    installation: { id: installation },
    repository: fake.repoPayload(api),
  })
  vault.collaborators.delete(miaGitHub.id)
  await fake.deliver("member", {
    action: "removed",
    installation: { id: installation },
    repository: fake.repoPayload(vault),
    member: { id: miaGitHub.id, login: miaGitHub.login },
  })
  await host.runJobs()
  expect(await view(address)).toEqual({ state: "hidden" })
})

test("public repositories are checked again from time to time, without any event", async () => {
  const bo = member("Bo")
  host.people.add(bo)
  const address = "https://github.com/octo/api/issues/1"
  expect(await view(address, bo)).toMatchObject({ state: "visible" })
  api.private = true
  await sync()
  expect(await view(address, bo)).toMatchObject({ state: "visible" })
  await host.sql.unsafe("update repositories set checked_at = now() - interval '2 hours'")
  await sync()
  expect(await view(address, bo)).toMatchObject({ state: "connect" })
})

test("someone removed twice, with identical bodies, loses access the second time too", async () => {
  const address = "https://github.com/octo/vault/issues/1"
  const membership = (action: string) => ({
    action,
    installation: { id: installation },
    repository: fake.repoPayload(vault),
    member: { id: miaGitHub.id, login: miaGitHub.login },
  })
  expect(await view(address)).toMatchObject({ state: "visible" })
  vault.collaborators.delete(miaGitHub.id)
  await fake.deliver("member", membership("removed"))
  await host.runJobs()
  expect(await view(address)).toEqual({ state: "hidden" })
  vault.collaborators.add(miaGitHub.id)
  await fake.deliver("member", membership("added"))
  await host.runJobs()
  expect(await view(address)).toMatchObject({ state: "visible" })
  vault.collaborators.delete(miaGitHub.id)
  await fake.deliver("member", membership("removed"))
  await host.runJobs()
  expect(await view(address)).toEqual({ state: "hidden" })
})

test("an answer GitHub gave before access was removed is not kept after", async () => {
  const address = "https://github.com/octo/vault/issues/1"
  const asked = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  fake.gate = (path) => {
    if (path !== `/repositories/${vault.id}`) return undefined
    fake.gate = null
    asked.resolve()
    return held.promise
  }
  const viewing = view(address)
  await asked.promise
  vault.collaborators.delete(miaGitHub.id)
  await fake.deliver("member", {
    action: "removed",
    installation: { id: installation },
    repository: fake.repoPayload(vault),
    member: { id: miaGitHub.id, login: miaGitHub.login },
  })
  await host.runJobs()
  held.resolve()
  await viewing
  expect(await view(address)).toEqual({ state: "hidden" })
})

test("the host keeps a person's answer no longer than it holds underneath", async () => {
  const key = host.linkKey("https://github.com/octo/vault/issues/1")!.split(":").slice(2).join(":")
  await fake.deliver("ping", { zen: "Design for failure." })
  const ask = async () =>
    (await provider().resolve([key], mia.id, AbortSignal.timeout(5000)))[key] as {
      maxAgeSeconds?: number
    }
  expect((await ask()).maxAgeSeconds).toBe(300)
  // Eight of its ten minutes have passed: the host may keep it two more, not five.
  await host.sql.unsafe("update visibility set checked_at = now() - interval '8 minutes'")
  expect((await ask()).maxAgeSeconds).toBeLessThanOrEqual(120)
})

test("a public repository outside every installation has no events: its card lives a minute", async () => {
  const bo = member("Bo")
  host.people.add(bo)
  await fake.deliver("ping", { zen: "Mind your words, they are important." })
  const outside = fake.repo("someone", "lib")
  const item = fake.item(outside, { title: "Before" })
  const address = "https://github.com/someone/lib/issues/1"
  await view(address, bo)
  await host.runJobs()
  expect(await view(address, bo)).toMatchObject({ card: { title: "Before" } })
  fake.touch(item, { title: "After" })
  await host.sql.unsafe("update cards set fetched_at = now() - interval '2 minutes'")
  expect(await view(address, bo)).toMatchObject({ card: { title: "After" } })
})

test("a repository removed from the installation drops what anyone saw of it", async () => {
  const address = "https://github.com/octo/vault/issues/1"
  expect(await view(address)).toMatchObject({ state: "visible" })
  fake.installations.get(installation)!.repos.delete(vault.id)
  await fake.deliver("installation_repositories", {
    action: "removed",
    installation: { id: installation },
    repositories_removed: [{ id: vault.id }],
  })
  await host.runJobs()
  // Cards of it now come from nowhere: the installation no longer reads it.
  await host.sql.unsafe("update cards set stale = true")
  expect(await view(address)).toEqual({ state: "hidden" })
})

test("events of installations not confirmed here are ignored", async () => {
  const stranger = fake.user("mallory")
  const theirs = fake.repo("mallory", "thing")
  const other = fake.install(stranger, [theirs])
  await fake.deliver("repository", {
    action: "renamed",
    installation: { id: other },
    repository: fake.repoPayload(theirs),
  })
  await host.runJobs()
  expect(
    await host.sql.unsafe("select 1 from repositories where id = $1", [theirs.id]),
  ).toHaveLength(0)
})

test("someone installing or removing the app on their own account drops nobody's answers", async () => {
  const stranger = fake.user("mallory")
  const other = fake.install(stranger, [fake.repo("mallory", "thing")])
  const before = host.invalidations.length
  await fake.deliver("installation", { action: "created", installation: { id: other } })
  await fake.deliver("installation", { action: "deleted", installation: { id: other } })
  await host.runJobs()
  expect(host.invalidations.slice(before)).toEqual([])
})

test("an installation removed on GitHub takes its cards with it", async () => {
  expect(await view("https://github.com/octo/vault/issues/1")).toMatchObject({ state: "visible" })
  await fake.deliver("installation", { action: "deleted", installation: { id: installation } })
  await host.runJobs()
  expect(await host.sql.unsafe("select key from cards where repository = $1", [vault.id])).toEqual(
    [],
  )
})
