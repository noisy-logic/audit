/**
 * Cards: which addresses become keys, what each kind of card shows, and who sees it. Public
 * repositories show to everyone; private ones only to a person whose own GitHub token sees the
 * repository, `connect` to people without an account and `hidden` to the rest. Also batching,
 * conditional requests, renames and transfers, GitHub's rate limits and the picker.
 */
import { afterEach, beforeEach, expect, test } from "bun:test"
import type { ComponentUser } from "@audit/component-sdk/server"
import { FakeGitHub, type FakeRepo, type FakeUser } from "./support/fake-github.ts"
import { parseAddress, parseKey } from "../src/keys.ts"
import { connect, makeHost, member, setUp, type TestHost } from "./support/host.ts"

let fake: FakeGitHub
let host: TestHost
let stop: () => Promise<void>
let octo: FakeUser
let api: FakeRepo
let vault: FakeRepo
let appId: string
let mia: ComponentUser
let bo: ComponentUser

const start = async (timings = {}) => {
  fake = new FakeGitHub("github.com")
  ;({ host, stop } = await makeHost(fake, timings))
  octo = fake.user("octo")
  api = fake.repo("octo", "api")
  vault = fake.repo("octo", "vault", { private: true, collaborators: [octo] })
  ;({ appId } = await setUp(host, fake, octo, [api, vault]))
  mia = member("Mia")
  bo = member("Bo")
  host.people.add(mia)
  host.people.add(bo)
}

beforeEach(async () => {
  await start()
})

afterEach(async () => {
  await stop?.()
  await host?.close()
  fake?.stop()
})

const key = (address: string) => {
  const found = host.linkKey(address)
  if (found === null) throw new Error(`${address} is not recognised`)
  return found
}

const view = async (user: ComponentUser, address: string) => {
  const found = key(address)
  return (await host.resolveLinks(user.id, [found]))[found]!
}

test("addresses become keys by repository id, of every kind; other addresses stay plain links", () => {
  const base = "https://github.com/octo/api"
  expect(host.linkKey(`${base}/issues/12`)).toBe(`github:item:github.com/@${api.id}/issue/12`)
  expect(host.linkKey(`${base}/pull/3/files`)).toBe(`github:item:github.com/@${api.id}/pull/3`)
  expect(host.linkKey(base)).toBe(`github:item:github.com/@${api.id}`)
  expect(host.linkKey(`${base}/commit/ABCDEF1234567`)).toBe(
    `github:item:github.com/@${api.id}/commit/abcdef1234567`,
  )
  expect(host.linkKey(`${base}/releases/tag/v1.0`)).toBe(
    `github:item:github.com/@${api.id}/release/v1.0`,
  )
  expect(host.linkKey(`${base}/issues/12#issuecomment-99`)).toBe(
    `github:item:github.com/@${api.id}/comment/99`,
  )
  expect(host.linkKey(`${base}/pull/3#discussion_r7`)).toBe(
    `github:item:github.com/@${api.id}/review-comment/7`,
  )
  expect(host.linkKey(`${base}/blob/main/src/a.ts#L3-L9`)).toBe(
    `github:item:github.com/@${api.id}/blob/main/src/a.ts#L3-L9`,
  )
  // A repository not seen yet is keyed by its name, lower case.
  expect(host.linkKey("https://github.com/Other/Thing/issues/1")).toBe(
    "github:item:github.com/other/thing/issue/1",
  )
  for (const plain of [
    "https://github.com/settings/profile",
    "https://github.com/octo/api/actions",
    "https://gitlab.com/octo/api/issues/1",
    "https://ghe.test/octo/api/issues/1",
    "javascript://github.com/octo/api/issues/1/%0aalert(1)",
    "http://github.com/octo/api/issues/1",
  ]) {
    expect(host.linkKey(plain)).toBeNull()
  }
})

test("a public issue shows to everyone; a private one to collaborators, `connect` without an account, hidden otherwise", async () => {
  fake.item(api, {
    title: "Public bug",
    labels: [{ name: "bug", color: "ff0000" }],
    assignees: ["octo"],
  })
  fake.item(vault, { title: "Private plan" })
  const publicView = await view(bo, "https://github.com/octo/api/issues/1")
  expect(publicView).toMatchObject({
    state: "visible",
    card: {
      kind: "Issue",
      title: "Public bug",
      subtitle: "octo/api #1",
      status: { label: "Open", tone: "open" },
      labels: [{ name: "bug", color: "#ff0000" }],
      people: [
        { name: "octocat", role: "author" },
        { name: "octo", role: "assignee" },
      ],
    },
  })
  const privateAddress = "https://github.com/octo/vault/issues/1"
  expect(await view(bo, privateAddress)).toMatchObject({
    state: "connect",
    path: "/x/github/connect?host=github.com",
  })
  const stranger = fake.user("stranger")
  await connect(host, fake, bo, stranger, appId)
  expect(await view(bo, privateAddress)).toEqual({ state: "hidden" })
  const collaborator = fake.user("mia-gh")
  vault.collaborators.add(collaborator.id)
  await connect(host, fake, mia, collaborator, appId)
  expect(await view(mia, privateAddress)).toMatchObject({
    state: "visible",
    card: { title: "Private plan" },
  })
  expect(await view(bo, privateAddress)).toEqual({ state: "hidden" })
})

test("a card's own words are in the reader's language", async () => {
  fake.item(api, { title: "Bug", state: "CLOSED", stateReason: "NOT_PLANNED" })
  const ana = { ...member("Ana"), locale: "pt-BR" }
  host.people.add(ana)
  expect(await view(ana, "https://github.com/octo/api/issues/1")).toMatchObject({
    card: { kind: "Issue", title: "Bug", status: { label: "Fechado como não planejado" } },
  })
  const eva = { ...member("Eva"), locale: "es" }
  host.people.add(eva)
  expect(await view(eva, "https://github.com/octo/api")).toMatchObject({
    card: {
      kind: "Repositorio",
      status: { label: "Público" },
      fields: [{ label: "Estrellas" }, { label: "Lenguaje" }],
    },
  })
})

test("guests get no `connect` offer where only members may connect", async () => {
  fake.item(vault, { title: "Private plan" })
  const guest = member("Gus", "guest")
  host.people.add(guest)
  expect(await view(guest, "https://github.com/octo/vault/issues/1")).toEqual({ state: "hidden" })
})

test("states, checks and reviews of issues and pull requests; repositories, commits, releases, files and comments", async () => {
  fake.item(api, { title: "Wontfix", state: "CLOSED", stateReason: "NOT_PLANNED" })
  fake.item(api, { title: "Done", state: "CLOSED", stateReason: "COMPLETED" })
  fake.item(api, { title: "Draft PR", pull: true, draft: true })
  fake.item(api, {
    title: "Merged PR",
    pull: true,
    state: "CLOSED",
    merged: true,
    checks: "SUCCESS",
    review: "APPROVED",
  })
  fake.item(api, {
    title: "Closed PR",
    pull: true,
    state: "CLOSED",
    checks: "FAILURE",
    review: "CHANGES_REQUESTED",
  })
  api.commits.set("abcdef1234567890", {
    sha: "abcdef1234567890abcdef1234567890abcdef12",
    message: "Fix the parser",
    author: "octo",
  })
  api.releases.set("v1.0", { tag: "v1.0", name: "First", prerelease: false })
  api.files.add("feature/x:src/a.ts")
  api.comments.set(99, {
    id: 99,
    body: "\nLooks good to me\nmore",
    author: "octo",
    number: 2,
    review: false,
  })
  const base = "https://github.com/octo/api"
  const addresses = [
    `${base}/issues/1`,
    `${base}/issues/2`,
    `${base}/pull/3`,
    `${base}/pull/4`,
    `${base}/pull/5`,
    base,
    `${base}/commit/abcdef1`,
    `${base}/releases/tag/v1.0`,
    `${base}/blob/feature/x/src/a.ts#L3-L9`,
    `${base}/issues/2#issuecomment-99`,
    `${base}/issues/77`,
  ]
  const views = await host.resolveLinks(bo.id, addresses.map(key))
  const card = (index: number) =>
    views[key(addresses[index]!)] as { state: string; card: Record<string, unknown> }
  expect(card(0).card.status).toEqual({ label: "Closed as not planned", tone: "closed" })
  expect(card(1).card.status).toEqual({ label: "Closed as completed", tone: "done" })
  expect(card(2).card.status).toEqual({ label: "Draft", tone: "draft" })
  expect(card(3).card).toMatchObject({
    kind: "Pull request",
    status: { label: "Merged", tone: "done" },
    fields: [
      { label: "Checks", value: "Passing" },
      { label: "Review", value: "Approved" },
    ],
  })
  expect(card(4).card).toMatchObject({
    status: { label: "Closed", tone: "closed" },
    fields: [
      { label: "Checks", value: "Failing" },
      { label: "Review", value: "Changes requested" },
    ],
  })
  expect(card(5).card).toMatchObject({
    kind: "Repository",
    title: "octo/api",
    status: { label: "Public" },
  })
  expect(card(6).card).toMatchObject({
    kind: "Commit",
    title: "Fix the parser",
    subtitle: "octo/api@abcdef1",
  })
  expect(card(7).card).toMatchObject({
    kind: "Release",
    title: "First",
    status: { label: "Published" },
  })
  expect(card(8).card).toMatchObject({
    kind: "File",
    title: "src/a.ts",
    subtitle: "octo/api @ feature/x",
    fields: [{ label: "Lines", value: "3–9" }],
  })
  expect(card(9).card).toMatchObject({
    kind: "Comment",
    title: "Looks good to me",
    subtitle: "octo/api #2",
  })
  // Nothing by that number: hidden, like anything the person may not see.
  expect(views[key(addresses[10]!)]).toEqual({ state: "hidden" })
  // Every key but the comment in one GraphQL query.
  expect(fake.queries.filter((query) => query.includes("query Cards"))).toHaveLength(1)
})

const graphqlCalls = () => fake.calls.filter((call) => call.path.endsWith("/graphql")).length

/**
 * Waits past a reset GitHub announced, in epoch seconds. A real wait: the reset travels as a
 * wall-clock time between two processes (the fake's server and the client's `Date.now`).
 */
const pastReset = (reset: number) => Bun.sleep(Math.max(0, reset * 1000 - Date.now()) + 50)

test("our own requests spend GitHub's limit: cached cards still show, nothing public stays hidden, nothing is asked until the reset", async () => {
  const bucket = `installation:${fake.installationOf(api)}`
  fake.windows.graphql = 3
  fake.limits.graphql = 2
  fake.item(api, { title: "Cached" })
  fake.item(api, { title: "Later" })
  api.comments.set(7, { id: 7, body: "Over REST", author: "octo", number: 1, review: false })
  const first = "https://github.com/octo/api/issues/1"
  expect(await view(bo, first)).toMatchObject({ state: "visible", card: { title: "Cached" } })
  await view(mia, first)
  expect(graphqlCalls()).toBe(1)
  // An event marks it stale; fetching it again spends the last point.
  await host.sql.unsafe("update cards set stale = true")
  expect(await view(bo, first)).toMatchObject({ state: "visible", card: { title: "Cached" } })
  const sent = graphqlCalls()
  await host.sql.unsafe("update cards set stale = true")
  // Spent: the stale card shows; one never fetched is not answered, and nothing of it is kept.
  expect(await view(bo, first)).toMatchObject({ state: "visible", card: { title: "Cached" } })
  const later = "https://github.com/octo/api/issues/2"
  expect(await view(bo, later)).toEqual({ state: "hidden" })
  expect(
    await host.sql`select key from cards where key = ${key(later).split(":").at(-1)!}`,
  ).toEqual([])
  expect(graphqlCalls()).toBe(sent)
  // REST is counted apart and goes on.
  expect(await view(bo, `${first}#issuecomment-7`)).toMatchObject({
    state: "visible",
    card: { title: "Over REST" },
  })
  await pastReset(fake.resetOf(bucket, "graphql"))
  expect(await view(bo, later)).toMatchObject({ state: "visible", card: { title: "Later" } })
}, 15_000)

test("a limit spent elsewhere is held to its reset, then cards are fetched again", async () => {
  const bucket = `installation:${fake.installationOf(api)}`
  const item = fake.item(api, { title: "Cached" })
  const address = "https://github.com/octo/api/issues/1"
  await view(bo, address)
  await host.sql.unsafe("update cards set stale = true")
  fake.spend(bucket, "graphql", 2)
  const before = graphqlCalls()
  expect(await view(bo, address)).toMatchObject({ state: "visible", card: { title: "Cached" } })
  // GitHub's answer said until when: the next look sends nothing.
  expect(await view(bo, address)).toMatchObject({ state: "visible", card: { title: "Cached" } })
  expect(graphqlCalls()).toBe(before + 1)
  await pastReset(fake.resetOf(bucket, "graphql"))
  fake.touch(item, { title: "Fresh" })
  expect(await view(bo, address)).toMatchObject({ state: "visible", card: { title: "Fresh" } })
}, 15_000)

test("a card GitHub could not answer for is not kept as missing; one it says does not exist is", async () => {
  fake.item(api, { title: "Behind SSO" })
  const address = "https://github.com/octo/api/issues/1"
  fake.graphqlFailure = "FORBIDDEN"
  expect(await view(bo, address)).toEqual({ state: "hidden" })
  fake.graphqlFailure = null
  expect(await view(bo, address)).toMatchObject({
    state: "visible",
    card: { title: "Behind SSO" },
  })
  // Nothing by that number: kept as missing, and not asked for again.
  expect(await view(bo, "https://github.com/octo/api/issues/9")).toEqual({ state: "hidden" })
  const before = graphqlCalls()
  expect(await view(bo, "https://github.com/octo/api/issues/9")).toEqual({ state: "hidden" })
  expect(graphqlCalls()).toBe(before)
})

test("a person's spent search limit stops only their searches", async () => {
  fake.limits.search = 1
  fake.item(vault, { title: "Search me private" })
  const collaborator = fake.user("mia-gh")
  vault.collaborators.add(collaborator.id)
  await connect(host, fake, mia, collaborator, appId)
  expect(await host.searchLinks("item", mia.id, "search me")).toHaveLength(1)
  const before = fake.calls.length
  expect(await host.searchLinks("item", mia.id, "search me")).toEqual([])
  expect(fake.calls.length).toBe(before)
  // Their token still answers what they may see.
  expect(await view(mia, "https://github.com/octo/vault/issues/1")).toMatchObject({
    state: "visible",
    card: { title: "Search me private" },
  })
})

test("a secondary rate limit holds requests back for its retry-after", async () => {
  fake.item(api, { title: "Limited" })
  fake.secondary.add(`installation:${fake.installationOf(api)}`)
  expect(await view(bo, "https://github.com/octo/api/issues/1")).toEqual({ state: "hidden" })
  const before = fake.calls.length
  fake.secondary.clear()
  expect(await view(bo, "https://github.com/octo/api/issues/1")).toEqual({ state: "hidden" })
  expect(fake.calls.length).toBe(before)
})

test("a person's answer about a repository is asked again with its ETag: 304 costs nothing", async () => {
  await stop()
  await host.close()
  fake.stop()
  await start({ visibilityMs: 0, cardWithoutEventsMs: 0, cardWithEventsMs: 0 })
  fake.item(vault, { title: "Private plan" })
  const collaborator = fake.user("mia-gh")
  vault.collaborators.add(collaborator.id)
  await connect(host, fake, mia, collaborator, appId)
  await view(mia, "https://github.com/octo/vault/issues/1")
  expect(fake.notModified).toBe(0)
  expect(await view(mia, "https://github.com/octo/vault/issues/1")).toMatchObject({
    state: "visible",
  })
  expect(fake.notModified).toBe(1)
})

test("addresses keep working after a rename, a transfer of the repository and of an issue", async () => {
  const outside = fake.repo("someone", "lib")
  fake.item(outside, { title: "Elsewhere" })
  const oldAddress = "https://github.com/someone/lib/issues/1"
  const nameKey = key(oldAddress)
  expect(nameKey).toBe("github:item:github.com/someone/lib/issue/1")
  fake.rename(outside, "someone-else", "library")
  // Not known here yet: Bo, without an account, is answered at once and the repository is
  // looked up behind the answer; public, it then shows. The old name redirects; once known, both
  // names give the same key by id.
  expect(await view(bo, oldAddress)).toMatchObject({ state: "connect" })
  await host.runJobs()
  expect(host.invalidations).toContainEqual({
    link: "item",
    viewer: null,
    keys: ["github.com/someone/lib/issue/1"],
  })
  expect(await view(bo, oldAddress)).toMatchObject({
    state: "visible",
    card: { subtitle: "someone-else/library #1" },
  })
  expect(key("https://github.com/someone-else/library/issues/1")).toBe(
    `github:item:github.com/@${outside.id}/issue/1`,
  )
  expect(key(oldAddress)).toBe(`github:item:github.com/@${outside.id}/issue/1`)
  expect((await host.resolveLinks(bo.id, [nameKey]))[nameKey]).toMatchObject({ state: "visible" })

  // An issue moved from api to another repository: its old address shows it where it is now.
  fake.item(api, { title: "Moving" })
  const target = fake.repo("octo", "tracker")
  fake.installations.get(fake.installationOf(api))!.repos.add(target.id)
  const moved = fake.transfer(api, 1, target)
  expect(await view(bo, "https://github.com/octo/api/issues/1")).toMatchObject({
    state: "visible",
    card: { title: "Moving", subtitle: `octo/tracker #${moved.number}` },
  })
})

test("GitHub's redirects and next pages are followed only on its own API, and its answers read only up to a size", async () => {
  // As a hostile host would: redirects and next pages to another scheme, port or path.
  fake.redirectBase = "http://api.github.com/elsewhere"
  fake.nextLink = "https://api.github.com:8443/elsewhere/installation/repositories?page=2"
  const outside = fake.repo("someone", "lib")
  fake.item(outside, { title: "Elsewhere" })
  fake.rename(outside, "someone-else", "library")
  expect(await view(bo, "https://github.com/someone/lib/issues/1")).toMatchObject({
    state: "connect",
  })
  fake.item(api, { title: "Huge" })
  fake.item(api, { title: "Moving" })
  const target = fake.repo("octo", "tracker")
  fake.installations.get(fake.installationOf(api))!.repos.add(target.id)
  fake.transfer(api, 2, target)
  expect(await view(bo, "https://github.com/octo/api/issues/2")).toEqual({ state: "hidden" })
  await fake.deliver("installation_repositories", {
    action: "added",
    installation: { id: fake.installationOf(api) },
  })
  await host.runJobs()
  expect(fake.calls.filter((call) => call.path.includes("/elsewhere"))).toEqual([])

  fake.padding = 9 * 1024 * 1024
  expect(await view(bo, "https://github.com/octo/api/issues/1")).toEqual({ state: "hidden" })
  // Nothing of it was kept: an answer of a sane size shows it.
  fake.padding = 0
  expect(await view(bo, "https://github.com/octo/api/issues/1")).toMatchObject({
    state: "visible",
    card: { title: "Huge" },
  })
})

test("the picker finds what the person's own token sees, on the installed accounts only", async () => {
  fake.item(api, { title: "Search me public" })
  fake.item(vault, { title: "Search me private" })
  const elsewhere = fake.repo("other", "thing")
  fake.item(elsewhere, { title: "Search me elsewhere" })
  expect(await host.searchLinks("item", bo.id, "search me")).toEqual([])
  await connect(host, fake, bo, fake.user("bo-gh"), appId)
  const found = await host.searchLinks("item", bo.id, "search me")
  expect(found.map((item) => item.card.title)).toEqual(["Search me public"])
  const collaborator = fake.user("mia-gh")
  vault.collaborators.add(collaborator.id)
  await connect(host, fake, mia, collaborator, appId)
  expect(
    (await host.searchLinks("item", mia.id, "search me")).map((item) => item.card.title).toSorted(),
  ).toEqual(["Search me private", "Search me public"])
})

test("a repository that takes over a known name never shows under the old one's id", async () => {
  const site = fake.repo("octo", "site")
  fake.item(site, { title: "Old public page" })
  const address = "https://github.com/octo/site/issues/1"
  await view(bo, address)
  await host.runJobs()
  expect(await view(bo, address)).toMatchObject({
    state: "visible",
    card: { title: "Old public page" },
  })
  const oldKey = `github:item:github.com/@${site.id}/issue/1`
  // The public repository goes; a private one takes its name, inside the installation.
  fake.repos.delete(site.id)
  const taken = fake.repo("octo", "site", { private: true, collaborators: [octo] })
  fake.item(taken, { title: "SECRET new private page" })
  fake.installations.get(fake.installationOf(api))!.repos.add(taken.id)
  await host.sql.unsafe("update cards set stale = true")
  expect((await host.resolveLinks(bo.id, [oldKey]))[oldKey]).toEqual({ state: "hidden" })
})

test("an issue moved twice shows where it is now, without looping", async () => {
  fake.item(api, { title: "Wanderer" })
  const second = fake.repo("octo", "second")
  const third = fake.repo("octo", "third")
  const moved = fake.transfer(api, 1, second)
  const address = "https://github.com/octo/api/issues/1"
  expect(await view(bo, address)).toMatchObject({
    state: "visible",
    card: { subtitle: `octo/second #${moved.number}` },
  })
  const last = fake.transfer(second, moved.number, third)
  await host.sql.unsafe("update cards set stale = true")
  expect(await view(bo, address)).toMatchObject({
    state: "visible",
    card: { subtitle: `octo/third #${last.number}` },
  })
})

test("addresses of a repository not known to be public keep its name in their key", async () => {
  expect(host.linkKey("https://github.com/octo/vault/issues/1")).toBe(
    "github:item:github.com/octo/vault/issue/1",
  )
  expect(host.linkKey("https://github.com/octo/nothing/issues/1")).toBe(
    "github:item:github.com/octo/nothing/issue/1",
  )
})

test("without an account, a private item and one that does not exist get the same answer, without asking GitHub", async () => {
  fake.item(vault, { title: "Private plan" })
  const keys = [
    key("https://github.com/octo/vault/issues/1"),
    key("https://github.com/octo/nothing/issues/1"),
    `github:item:github.com/@${vault.id}/blob/main/.env`,
    "github:item:github.com/@99999999/issue/45",
  ]
  const before = fake.calls.length
  const views = await host.resolveLinks(bo.id, keys)
  expect(fake.calls.length).toBe(before)
  expect(views[keys[0]!]).toMatchObject({ state: "connect" })
  for (const one of keys) expect(views[one]).toEqual(views[keys[0]!]!)
  // Looked up behind the answers, they stay the same.
  await host.runJobs()
  const again = await host.resolveLinks(bo.id, keys)
  for (const one of keys) expect(again[one]).toEqual(views[keys[0]!]!)
})

test("with an account that does not see it, a private item and one that does not exist get the same answer at the same cost", async () => {
  fake.item(vault, { title: "Private plan" })
  await connect(host, fake, bo, fake.user("bo-gh"), appId)
  const cost = async (one: string) => {
    const before = fake.calls.length
    const seen = (await host.resolveLinks(bo.id, [one]))[one]
    return { seen, calls: fake.calls.length - before }
  }
  const existing = key("https://github.com/octo/vault/issues/1")
  const missing = key("https://github.com/octo/nothing/issues/1")
  expect(await cost(existing)).toEqual({ seen: { state: "hidden" }, calls: 1 })
  expect(await cost(missing)).toEqual({ seen: { state: "hidden" }, calls: 1 })
  // Both answers are kept alike.
  expect(await cost(existing)).toEqual({ seen: { state: "hidden" }, calls: 0 })
  expect(await cost(missing)).toEqual({ seen: { state: "hidden" }, calls: 0 })
})

test("only https addresses are GitHub addresses, also where tracking parses them", () => {
  const hosts = new Set(["github.com"])
  for (const address of [
    "javascript://github.com/octo/api/issues/1/%0aalert(1)",
    "http://github.com/octo/api/issues/1",
  ]) {
    expect(parseAddress(new URL(address), hosts, () => undefined)).toBeNull()
  }
  expect(
    parseAddress(new URL("https://github.com/octo/api/issues/1"), hosts, () => undefined),
  ).not.toBeNull()
})

test("an issue GitHub says moved to a repository named `..` is not looked for there", async () => {
  fake.item(api, { title: "Moving" })
  const odd = fake.repo("octo", "..")
  fake.installations.get(fake.installationOf(api))!.repos.add(odd.id)
  fake.transfer(api, 1, odd)
  expect(await view(bo, "https://github.com/octo/api/issues/1")).toEqual({ state: "hidden" })
  expect(fake.calls.filter((call) => /\/repos\/?(\?|$)|\/\.\.(\/|$)/.test(call.path))).toEqual([])
})

test("`.` and `..` are never an owner or a repository, in addresses or keys", () => {
  const hosts = new Set(["github.com"])
  // `..git` and `...git` name `.` and `..` once `.git` is taken off.
  for (const address of [
    "https://github.com/octo/..git/issues/1",
    "https://github.com/octo/...git/issues/1",
  ]) {
    expect(parseAddress(new URL(address), hosts, () => undefined)).toBeNull()
  }
  for (const given of [
    "github.com/octo/./issue/1",
    "github.com/octo/../issue/1",
    "github.com/./api/issue/1",
    "github.com/../api",
  ]) {
    expect(parseKey(given)).toBeNull()
  }
  expect(parseKey("github.com/octo/.github/issue/1")).not.toBeNull()
  expect(
    parseAddress(new URL("https://github.com/octo/.github/issues/1"), hosts, () => undefined),
  ).not.toBeNull()
})
