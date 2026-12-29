/**
 * Tasks that track GitHub issues and pull requests, in the real server: only someone whose own
 * GitHub account sees an item may track it; closing and reopening move the task, as the component
 * on that person's behalf; a person's own move wins until the item changes again; tracking pauses
 * with a reason when the tracker loses the repository and resumes when it is back; the project's
 * choices (wait for all items, the title following) apply; items naming the task's ref are only
 * suggested. Lost and out-of-order deliveries take the same path as cards, tested with them.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { FakeGitHub, type FakeItem, type FakeRepo, type FakeUser } from "./support/fake-github.ts"
import { eventually, type GitHubServer, type Member, startGitHubServer } from "./support/server.ts"

setDefaultTimeout(120_000)

let fake: FakeGitHub
let github: GitHubServer
let miaGitHub: FakeUser
let vault: FakeRepo
let api: FakeRepo
let mia: Member
let bo: Member
let cy: Member
let projectId: string
let columns: Array<{ id: string; name: string; category: string }>

interface Task {
  readonly id: string
  readonly ref: string
  readonly title: string
  readonly columnId: string
}

interface Tracking {
  readonly paused: string | null
  readonly items: Array<{
    id: string
    visible: boolean
    key?: string
    url?: string
    private?: boolean
    shared?: boolean
  }>
  readonly suggestions: Array<{ key: string; url: string }>
}

const issue = (repo: FakeRepo, item: FakeItem) =>
  `https://github.com/${repo.owner}/${repo.name}/issues/${item.number}`

const payload = (repo: FakeRepo, item: FakeItem, action: string) => ({
  action,
  installation: { id: github.installation },
  repository: fake.repoPayload(repo),
  issue: { number: item.number, title: item.title },
})

const newTask = async (title: string) => {
  const project = await github.json<{ defaultBoardId: string }>(
    "GET",
    `/api/projects/${projectId}`,
    github.owner.cookie,
  )
  return github.json<Task>(
    "POST",
    `/api/boards/${project.defaultBoardId}/tasks`,
    github.owner.cookie,
    { title },
  )
}

const taskOf = (id: string) => github.json<Task>("GET", `/api/tasks/${id}`, github.owner.cookie)

const tracking = (id: string, person: Member = mia) =>
  github.json<Tracking>("GET", `/api/components/github/tasks/${id}/tracking`, person.cookie)

const track = (id: string, url: string, person: Member = mia) =>
  github.call("POST", `/api/components/github/tasks/${id}/tracking`, person.cookie, { url })

const column = (category: string) => columns.find((item) => item.category === category)!.id

const settle = (id: string, check: (task: Task) => boolean) =>
  eventually(async () => {
    const task = await taskOf(id)
    return check(task) ? task : undefined
  })

const setProject = (values: Record<string, unknown>) =>
  github.json("PUT", `/api/component-settings/github/projects/${projectId}`, github.owner.cookie, {
    values,
  })

beforeAll(async () => {
  fake = new FakeGitHub("github.com")
  const octo = fake.user("octo")
  miaGitHub = fake.user("mia-gh")
  api = fake.repo("octo", "api")
  vault = fake.repo("octo", "vault", { private: true, collaborators: [octo, miaGitHub] })
  github = await startGitHubServer(fake, octo, [api, vault])
  mia = await github.addMember("Mia")
  bo = await github.addMember("Bo")
  cy = await github.addMember("Cy")
  await github.connect(mia, miaGitHub)
  await github.connect(bo, fake.user("bo-gh"))
  const project = await github.json<{ id: string; defaultBoardId: string }>(
    "POST",
    "/api/projects",
    github.owner.cookie,
    {
      name: "Engineering",
    },
  )
  projectId = project.id
  columns = (
    await github.json<{ columns: typeof columns }>(
      "GET",
      `/api/boards/${project.defaultBoardId}`,
      github.owner.cookie,
    )
  ).columns
}, 180_000)

afterAll(async () => {
  await github?.stop()
  fake?.stop()
})

test("the finish column is one of the project's own columns, never another's", async () => {
  await expect(setProject({ finish_column: crypto.randomUUID() })).rejects.toThrow(/422/)
  await setProject({ finish_column: column("in_progress") })
  await setProject({ finish_column: null })
})

test("only someone whose own GitHub account sees the item may track it", async () => {
  const item = fake.item(vault, { title: "Private work" })
  const task = await newTask("Ship it")
  expect((await track(task.id, issue(vault, item), bo)).status).toBe(404)
  expect((await track(task.id, issue(vault, item), cy)).status).toBe(409)
  expect((await track(task.id, "https://github.com/octo/vault", mia)).status).toBe(400)
  expect((await track(task.id, issue(vault, item))).status).toBe(201)
  expect((await tracking(task.id)).items.map((tracked) => tracked.url)).toEqual([
    issue(vault, item),
  ])
  // Bo sees that the task tracks something, by an id of its own: not its address, nor its key.
  expect((await tracking(task.id, bo)).items).toEqual([{ id: expect.any(String), visible: false }])
})

test("someone who may not see a private item gets nothing of it from any route; shared, its title alone", async () => {
  const item = fake.item(vault, {
    title: "PRIVATE-TITLE leak probe",
    labels: [{ name: "secret-label", color: "d73a4a" }],
  })
  const url = issue(vault, item)
  const task = await newTask("Leak probe")
  expect((await track(task.id, url)).status).toBe(201)
  const mine = (await tracking(task.id)).items
  expect(mine).toMatchObject([{ visible: true, url, private: true, shared: false }])
  const secrets = ["PRIVATE-TITLE", "leak probe", "secret-label", "vault", `/issues/${item.number}`]
  const clean = (text: string) => {
    for (const secret of secrets) expect(text).not.toContain(secret)
  }
  // A preview repeats the address and key the person asked with; what it adds is its view.
  const views = (preview: string) =>
    (JSON.parse(preview) as Array<{ view: Record<string, unknown> }>).map((one) => {
      // `connect` adds where to connect an account, and what to call it.
      expect(
        Object.keys(one.view).filter((key) => !["state", "path", "label"].includes(key)),
      ).toEqual([])
      clean(JSON.stringify(one.view))
      return one.view["state"]
    })
  const answers = async (person: Member) => {
    const routes: Array<[string, string, unknown?]> = [
      ["GET", `/api/components/github/tasks/${task.id}/tracking`],
      ["POST", "/api/components/github/marks", { taskIds: [task.id] }],
      ["POST", "/api/links/preview", { addresses: [url] }],
      ["GET", "/api/links/search?component=github&link=item&q=leak%20probe"],
      ["GET", `/api/tasks/${task.id}`],
    ]
    const texts: Array<string> = []
    for (const [method, path, body] of routes) {
      const response = await github.call(method, path, person.cookie, body)
      expect(response.status).toBe(200)
      texts.push(await response.text())
    }
    return texts
  }
  for (const person of [bo, cy]) {
    const [view, marks, preview, search, taskJson] = await answers(person)
    for (const text of [view!, marks!, search!, taskJson!]) clean(text)
    expect(views(preview!)).toEqual([expect.stringMatching(/^(hidden|connect)$/)])
    expect(JSON.parse(view!).items).toEqual([{ id: mine[0]!.id, visible: false }])
    expect(JSON.parse(marks!)).toEqual({})
    expect(JSON.parse(search!)).toEqual([])
  }
  // Mia sees its mark: one open issue.
  expect(
    await github.json("POST", "/api/components/github/marks", mia.cookie, { taskIds: [task.id] }),
  ).toEqual({ [task.id]: { paused: null, items: [{ kind: "issue", state: "open" }] } })

  // Shared, with the project's title following: the title reaches Bo, and nothing more.
  await setProject({ follow_title: true })
  expect(
    (
      await github.call(
        "PUT",
        `/api/components/github/tasks/${task.id}/tracking/${mine[0]!.id}/share`,
        mia.cookie,
        { share: true },
      )
    ).status,
  ).toBe(204)
  await settle(task.id, (now) => now.title === "PRIVATE-TITLE leak probe")
  const [view, marks, preview, search, taskJson] = await answers(bo)
  expect((JSON.parse(taskJson!) as Task).title).toBe("PRIVATE-TITLE leak probe")
  for (const text of [view!, marks!, search!]) clean(text)
  expect(views(preview!)).toEqual(["hidden"])
  expect(taskJson).not.toContain("secret-label")
  expect(taskJson).not.toContain("vault")
  expect(JSON.parse(view!).items).toEqual([{ id: mine[0]!.id, visible: false }])
  expect(JSON.parse(marks!)).toEqual({})
  await setProject({ follow_title: false })
})

test("the tracker's export holds no title of a private item they track", async () => {
  const item = fake.item(vault, { title: "PRIVATE-TITLE export probe" })
  const task = await newTask("Export probe")
  expect((await track(task.id, issue(vault, item))).status).toBe(201)
  const exported = await github.call("GET", "/api/me/export", mia.cookie)
  expect(exported.status).toBe(200)
  expect(await exported.text()).not.toContain("export probe")
})

test("tracking answers alike for a private item and one that does not exist", async () => {
  const item = fake.item(vault, { title: "Private work" })
  const task = await newTask("Probe")
  const answer = async (url: string, person: Member) => {
    const response = await track(task.id, url, person)
    return { status: response.status, body: await response.text() }
  }
  for (const person of [cy, bo]) {
    expect(await answer("https://github.com/octo/no-such-repo/issues/1", person)).toEqual(
      await answer(issue(vault, item), person),
    )
  }
})

test("an item GitHub says lives in a repository named `..` is not looked for there", async () => {
  const from = fake.repo("octo", "moving")
  const item = fake.item(from, { title: "Moving away" })
  fake.transfer(from, item.number, fake.repo("octo", ".."))
  const task = await newTask("Odd move")
  const before = fake.calls.length
  expect((await track(task.id, issue(from, item))).status).not.toBe(201)
  expect(
    fake.calls.slice(before).filter((call) => /\/repos\/?(\?|$)|\/\.\.(\/|$)/.test(call.path)),
  ).toEqual([])
})

test("closing moves the task as the component for the tracker; reopening moves it back", async () => {
  const item = fake.item(vault, { title: "Close me" })
  const task = await newTask("Close me")
  const start = task.columnId
  expect((await track(task.id, issue(vault, item))).status).toBe(201)
  fake.touch(item, { state: "CLOSED", stateReason: "COMPLETED" })
  await fake.deliver("issues", payload(vault, item, "closed"))
  await settle(task.id, (now) => now.columnId === column("done"))
  // The history shows the component acting for Mia.
  const trail = await github.server.db.superuser.unsafe<Array<{ row: string }>>(
    `select row_to_json(t)::text as row from public.trail_events t where t.entity_id::text = $1`,
    [task.id],
  )
  expect(
    trail.some((entry) => entry.row.includes("github") && entry.row.includes(mia.userId)),
  ).toBe(true)
  // The reason names the item for who may see it, and only "a linked item" for the others.
  const reason = async (person: Member) =>
    (
      await github.json<{ activity: Array<{ action: string; reason?: string }> }>(
        "GET",
        `/api/tasks/${task.id}`,
        person.cookie,
      )
    ).activity.find((entry) => entry.action === "task.moved")?.reason
  expect(await reason(mia)).toBe("GitHub: Close me was closed")
  expect(await reason(bo)).toBe("GitHub: a linked item was closed")
  fake.touch(item, { state: "OPEN" })
  await fake.deliver("issues", payload(vault, item, "reopened"))
  await settle(task.id, (now) => now.columnId === start)
})

test("a person's own move wins until the item changes again", async () => {
  const item = fake.item(vault, { title: "Contested" })
  const task = await newTask("Contested")
  await track(task.id, issue(vault, item))
  fake.touch(item, { state: "CLOSED" })
  await fake.deliver("issues", payload(vault, item, "closed"))
  await settle(task.id, (now) => now.columnId === column("done"))
  // The owner disagrees and moves it back by hand.
  await github.json("POST", `/api/tasks/${task.id}/move`, github.owner.cookie, {
    columnId: column("in_progress"),
    afterTaskId: null,
  })
  // An edit that changes nothing of the state, and the same close redelivered: the task stays.
  fake.touch(item, { title: "Contested (edited)" })
  await fake.deliver("issues", payload(vault, item, "edited"))
  await fake.redeliver(
    fake.log.find(
      (entry) =>
        entry.event === "issues" && (entry.payload as { action: string }).action === "closed",
    )!.guid,
  )
  await Bun.sleep(1500)
  expect((await taskOf(task.id)).columnId).toBe(column("in_progress"))
  // Reopened and closed again: the item changed, so the task follows again.
  fake.touch(item, { state: "OPEN" })
  await fake.deliver("issues", payload(vault, item, "reopened"))
  fake.touch(item, { state: "CLOSED" })
  await fake.deliver("issues", payload(vault, item, "closed"))
  await settle(task.id, (now) => now.columnId === column("done"))
})

test("tracking pauses with a reason when the tracker loses the repository, and resumes", async () => {
  const item = fake.item(vault, { title: "Paused" })
  const task = await newTask("Paused")
  await track(task.id, issue(vault, item))
  vault.collaborators.delete(miaGitHub.id)
  await fake.deliver("member", {
    action: "removed",
    installation: { id: github.installation },
    repository: fake.repoPayload(vault),
    member: { id: miaGitHub.id, login: miaGitHub.login },
  })
  await eventually(async () =>
    (await tracking(task.id)).paused === "github_access" ? true : undefined,
  )
  // Closed meanwhile: nothing moves while paused.
  fake.touch(item, { state: "CLOSED" })
  await fake.deliver("issues", payload(vault, item, "closed"))
  await Bun.sleep(1500)
  expect((await taskOf(task.id)).columnId).not.toBe(column("done"))
  vault.collaborators.add(miaGitHub.id)
  await fake.deliver("member", {
    action: "added",
    installation: { id: github.installation },
    repository: fake.repoPayload(vault),
    member: { id: miaGitHub.id, login: miaGitHub.login },
  })
  await eventually(async () => ((await tracking(task.id)).paused === null ? true : undefined))
  // What happened during the pause is acted on once it resumes.
  await settle(task.id, (now) => now.columnId === column("done"))
})

test("with 'only when all are finished', the task waits for the last item; the title follows the first", async () => {
  await setProject({ wait_for_all: true, follow_title: true })
  const first = fake.item(api, { title: "Part one" })
  const second = fake.item(api, { title: "Part two", pull: true })
  const task = await newTask("Parts")
  await track(task.id, issue(api, first))
  await track(task.id, `https://github.com/octo/api/pull/${second.number}`)
  await settle(task.id, (now) => now.title === "Part one")
  fake.touch(first, { state: "CLOSED", title: "Part one, done" })
  await fake.deliver("issues", payload(api, first, "closed"))
  await settle(task.id, (now) => now.title === "Part one, done")
  expect((await taskOf(task.id)).columnId).not.toBe(column("done"))
  fake.touch(second, { state: "CLOSED", merged: true })
  await fake.deliver("pull_request", {
    action: "closed",
    installation: { id: github.installation },
    repository: fake.repoPayload(api),
    pull_request: { number: second.number },
  })
  await settle(task.id, (now) => now.columnId === column("done"))
  await setProject({ wait_for_all: false, follow_title: false })
})

test("a private item's title follows only once its tracker agreed, shown who sees the task", async () => {
  await setProject({ follow_title: true })
  const item = fake.item(vault, { title: "PRIVATE-TITLE acquisition plan" })
  const task = await newTask("Plan")
  expect((await track(task.id, issue(vault, item))).status).toBe(201)
  expect((await taskOf(task.id)).title).toBe("Plan")
  // Before agreeing, Mia sees whom the title would reach.
  const audience = await github.json<{ people: Array<{ id: string }>; more: boolean }>(
    "GET",
    `/api/components/github/tasks/${task.id}/tracking/audience`,
    mia.cookie,
  )
  expect(audience.people.map((person) => person.id)).toEqual(
    expect.arrayContaining([mia.userId, bo.userId, github.owner.userId]),
  )
  const [tracked] = (await tracking(task.id)).items
  const share = (person: Member) =>
    github.call(
      "PUT",
      `/api/components/github/tasks/${task.id}/tracking/${tracked!.id}/share`,
      person.cookie,
      { share: true },
    )
  // Only the tracker may agree.
  expect((await share(bo)).status).toBe(403)
  expect((await share(mia)).status).toBe(204)
  await settle(task.id, (now) => now.title === "PRIVATE-TITLE acquisition plan")
  await setProject({ follow_title: false })
})

test("assignees are matched by GitHub id: a login taken over by someone else assigns nobody", async () => {
  await setProject({ follow_assignees: true })
  const dee = await github.addMember("Dee")
  const deeGitHub = fake.user("dee-gh")
  await github.connect(dee, deeGitHub)
  // Dee renames their GitHub account; someone else takes the old login and is assigned.
  deeGitHub.login = "dee-renamed"
  fake.user("dee-gh")
  const item = fake.item(api, { title: "Taken login", assignees: ["dee-gh"] })
  const task = await newTask("Taken login")
  expect((await track(task.id, issue(api, item))).status).toBe(201)
  const assigned = await github.json<{ assignees: Array<string> }>(
    "GET",
    `/api/tasks/${task.id}`,
    github.owner.cookie,
  )
  expect(assigned.assignees).toEqual([])
  await setProject({ follow_assignees: false })
})

test("a task tracks at most 20 items", async () => {
  const task = await newTask("Many")
  for (let index = 0; index < 20; index++) {
    const item = fake.item(api, { title: `Item ${index}` })
    expect((await track(task.id, issue(api, item))).status).toBe(201)
  }
  const one = fake.item(api, { title: "One too many" })
  expect((await track(task.id, issue(api, one))).status).toBe(409)
})

test("a finishing column that is deleted falls back to the first column of its category", async () => {
  const project = await github.json<{ defaultBoardId: string }>(
    "GET",
    `/api/projects/${projectId}`,
    github.owner.cookie,
  )
  const extra = await github.json<{ id: string }>(
    "POST",
    `/api/boards/${project.defaultBoardId}/columns`,
    github.owner.cookie,
    {
      name: "Shipped",
      category: "done",
    },
  )
  await setProject({ finish_column: extra.id })
  const one = fake.item(api, { title: "Ship one" })
  const task = await newTask("Ship one")
  await track(task.id, issue(api, one))
  fake.touch(one, { state: "CLOSED" })
  await fake.deliver("issues", payload(api, one, "closed"))
  await settle(task.id, (now) => now.columnId === extra.id)
  await github.json("POST", `/api/tasks/${task.id}/move`, github.owner.cookie, {
    columnId: column("todo"),
    afterTaskId: null,
  })
  await github.json("POST", `/api/columns/${extra.id}/delete`, github.owner.cookie, {
    moveTasksTo: column("todo"),
  })
  const two = fake.item(api, { title: "Ship two" })
  const next = await newTask("Ship two")
  await track(next.id, issue(api, two))
  fake.touch(two, { state: "CLOSED" })
  await fake.deliver("issues", payload(api, two, "closed"))
  await settle(next.id, (now) => now.columnId === column("done"))
  await setProject({ finish_column: null })
})

test("an item naming the task's ref is suggested, never tracked by itself", async () => {
  const task = await newTask("Suggested")
  const item = fake.item(api, { title: "Fix the crash", body: `Fixes ${task.ref}.` })
  await fake.deliver("issues", payload(api, item, "opened"))
  const view = await eventually(async () => {
    const found = await tracking(task.id)
    return found.suggestions.length > 0 ? found : undefined
  })
  expect(view.suggestions.map((suggestion) => suggestion.url)).toEqual([issue(api, item)])
  expect(view.items).toEqual([])
  // A private item naming the ref is suggested only to people who see it.
  const hidden = fake.item(vault, { title: "Secret fix", body: `Also ${task.ref}` })
  await fake.deliver("issues", payload(vault, hidden, "opened"))
  await eventually(async () =>
    (await tracking(task.id, mia)).suggestions.length === 2 ? true : undefined,
  )
  expect((await tracking(task.id, bo)).suggestions.map((suggestion) => suggestion.url)).toEqual([
    issue(api, item),
  ])
})

test("a revoked delegation pauses the tracker's tasks; tracking again resumes them", async () => {
  const item = fake.item(vault, { title: "Delegated" })
  const task = await newTask("Delegated")
  await track(task.id, issue(vault, item))
  const delegations = await github.json<
    Array<{ id: string; componentId: string; revokedAt: string | null }>
  >("GET", "/api/delegations", mia.cookie)
  for (const delegation of delegations.filter(
    (one) => one.componentId === "github" && one.revokedAt === null,
  )) {
    await github.json("POST", `/api/delegations/${delegation.id}/revoke`, mia.cookie)
  }
  await eventually(async () =>
    (await tracking(task.id)).paused === "delegation" ? true : undefined,
  )
  fake.touch(item, { state: "CLOSED" })
  await fake.deliver("issues", payload(vault, item, "closed"))
  await Bun.sleep(1500)
  expect((await taskOf(task.id)).columnId).not.toBe(column("done"))
  // Mia tracks it again: a new delegation, and what happened meanwhile is acted on.
  expect((await track(task.id, issue(vault, item))).status).toBe(201)
  expect((await tracking(task.id)).paused).toBeNull()
  await settle(task.id, (now) => now.columnId === column("done"))
})

test("assignees follow the first item: linked people who may see the task, nobody else", async () => {
  const ola = await github.addMember("Ola")
  await github.connect(ola, fake.user("ola-gh"))
  const ops = await github.json<{ id: string; defaultBoardId: string }>(
    "POST",
    "/api/projects",
    github.owner.cookie,
    {
      name: "Operations",
      visibility: "restricted",
    },
  )
  await github.json("POST", `/api/projects/${ops.id}/access`, github.owner.cookie, {
    principalType: "user",
    principalId: mia.userId,
    role: "editor",
  })
  await github.json(
    "PUT",
    `/api/component-settings/github/projects/${ops.id}`,
    github.owner.cookie,
    {
      values: { follow_assignees: true },
    },
  )
  // Assigned on GitHub: Mia (linked), someone with no Audit account, and Ola (linked, but not in the project).
  const item = fake.item(api, { title: "Assigned", assignees: ["mia-gh", "ghost", "ola-gh"] })
  const task = await github.json<Task & { assignees: Array<string> }>(
    "POST",
    `/api/boards/${ops.defaultBoardId}/tasks`,
    github.owner.cookie,
    { title: "Assigned" },
  )
  expect((await track(task.id, issue(api, item))).status).toBe(201)
  const assignees = async () =>
    (
      await github.json<{ assignees: Array<string> }>(
        "GET",
        `/api/tasks/${task.id}`,
        github.owner.cookie,
      )
    ).assignees
  expect(await assignees()).toEqual([mia.userId])
  fake.touch(item, { assignees: [] })
  await fake.deliver("issues", payload(api, item, "unassigned"))
  await eventually(async () => ((await assignees()).length === 0 ? true : undefined))
})
