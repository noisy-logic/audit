/**
 * GitHub against a fake GitHub (the component's own test double) on the Enterprise host
 * `github.e2e.test`, which never resolves: the server's build for these tests sends its requests to
 * the fake, and the browser's visits to that host (the app's manifest form, installing,
 * authorizing) are played here. Nothing reaches github.com.
 *
 * The steps build on each other: set-up, then people's accounts, then cards, then tracking.
 */
import { writeFileSync } from "node:fs"
import { expect, test, type Page, type Route } from "@playwright/test"
import {
  FakeGitHub,
  type FakeItem,
  type FakeRepo,
  type FakeUser,
} from "../../../components/github/test/support/fake-github.ts"
import {
  api,
  BASE_URL,
  enableGitHub,
  newMember,
  OWNER_STATE,
  paragraph,
  unique,
} from "./helpers.ts"

test.use({ storageState: OWNER_STATE })
test.describe.configure({ mode: "serial" })

const HOST = "github.e2e.test"

let fake: FakeGitHub
let octo: FakeUser
let bob: FakeUser
let pub: FakeRepo
let vault: FakeRepo
let items: Record<string, FakeItem>
let callback = ""
let installation = 0

const address = (repo: FakeRepo, item: FakeItem) =>
  `https://${HOST}/${repo.owner}/${repo.name}/${item.pull ? "pull" : "issues"}/${item.number}`

/** Plays GitHub's pages for `user`: creating the app, installing it, authorizing it. */
const playGitHub = async (page: Page, user: () => FakeUser) => {
  await page.route(`https://${HOST}/**`, async (route: Route) => {
    const url = new URL(route.request().url())
    const redirect = (to: string) => route.fulfill({ status: 303, headers: { location: to } })
    if (url.pathname.endsWith("/settings/apps/new")) {
      const manifest = new URLSearchParams(route.request().postData() ?? "").get("manifest") ?? ""
      const parsed = JSON.parse(manifest) as { redirect_url: string; callback_urls: string[] }
      callback = parsed.callback_urls[0] ?? ""
      const code = fake.createApp(manifest, user().login)
      // GitHub answers the posted form with its own page, then sends the admin back: a redirect of
      // the post itself would be held to Audit's form-action policy.
      const back = `${parsed.redirect_url}?code=${code}&state=${url.searchParams.get("state")}`
      return route.fulfill({
        status: 200,
        contentType: "text/html",
        body: `<!doctype html><title>GitHub</title><meta http-equiv="refresh" content="0;url=${back}">`,
      })
    }
    if (url.pathname.includes("/installations/new")) {
      const done = fake.installAndAuthorize(user(), url.href, [pub, vault])
      installation = done.installation
      return redirect(
        `${callback}?code=${done.code}&state=${done.state}&installation_id=${done.installation}`,
      )
    }
    if (url.pathname === "/login/oauth/authorize") {
      const { code, state } = fake.authorize(user(), url.href)
      return redirect(`${url.searchParams.get("redirect_uri")}?code=${code}&state=${state}`)
    }
    // A link on a card: GitHub's own page, which this test does not open.
    return route.fulfill({ status: 200, contentType: "text/html", body: "<title>GitHub</title>" })
  })
}

const delivered = (event: string, payload: Record<string, unknown>) =>
  fake.deliver(event, { installation: { id: installation }, ...payload })

let projectId = ""
let projectSlug = ""
let boardId = ""

const newTask = async (page: Page, title: string, text?: string) =>
  api<{ id: string; number: number; columnId: string }>(
    page.request,
    "POST",
    `/api/boards/${boardId}/tasks`,
    { title, ...(text === undefined ? {} : { description: paragraph(text) }) },
  )

const taskOf = (page: Page, id: string) =>
  api<{ columnId: string }>(page.request, "GET", `/api/tasks/${id}`)

test.beforeAll(() => {
  fake = new FakeGitHub(HOST)
  writeFileSync(process.env.E2E_GITHUB_FILE ?? "", JSON.stringify({ origin: fake.origin }))
  octo = fake.user("octo-admin", ["acme"])
  bob = fake.user("bob")
  pub = fake.repo("acme", "api")
  vault = fake.repo("acme", "vault", { private: true, collaborators: [octo] })
  const many = Array.from({ length: 30 }, (_, index) => ({
    name: `area-${index + 1}`,
    color: (0x101010 * ((index % 15) + 1)).toString(16).padStart(6, "0").slice(0, 6),
  }))
  items = {
    open: fake.item(pub, {
      title:
        "Parser drops trailing commas in arrays that span more than one line of the input file",
      labels: many,
      assignees: ["octo-admin", "bob"],
    }),
    completed: fake.item(pub, {
      title: "Crash on empty input",
      state: "CLOSED",
      stateReason: "COMPLETED",
    }),
    notPlanned: fake.item(pub, {
      title: "Support punch cards",
      state: "CLOSED",
      stateReason: "NOT_PLANNED",
    }),
    rtl: fake.item(pub, { title: "إصلاح ترتيب العناصر في القائمة" }),
    draft: fake.item(pub, { title: "Draft: faster tokenizer", pull: true, draft: true }),
    review: fake.item(pub, {
      title: "Stream large files",
      pull: true,
      checks: "SUCCESS",
      review: "APPROVED",
      additions: 120,
      deletions: 4,
      changedFiles: 3,
    }),
    merged: fake.item(pub, {
      title: "Bump dependencies",
      pull: true,
      merged: true,
      state: "CLOSED",
    }),
    closedPull: fake.item(pub, {
      title: "Experiment",
      pull: true,
      state: "CLOSED",
      checks: "FAILURE",
    }),
    secret: fake.item(vault, { title: "Rotate the vault master key" }),
    tracked: fake.item(pub, { title: "Ship the importer" }),
    secretTracked: fake.item(vault, { title: "Audit vault access" }),
  }
})

test.afterAll(() => fake.stop())

test("an admin registers the app, is warned that a person owns it, and installs it", async ({
  page,
}) => {
  await enableGitHub(page.request)
  await api(page.request, "PUT", "/api/component-settings/github/workspace", {
    values: { enterprise_hosts: HOST },
  })
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("GitHub project"),
  })
  projectId = project.id
  projectSlug = project.slug
  boardId = (
    await api<{ defaultBoardId: string }>(page.request, "GET", `/api/projects/${projectId}`)
  ).defaultBoardId
  await playGitHub(page, () => octo)

  await page.goto("/x/github/")
  await expect(page.getByText("Audit never writes to GitHub")).toBeVisible()
  // Without an organization, the app would be the admin's own: said before anything happens.
  await expect(page.getByText(/the app will belong to your personal GitHub account/)).toBeVisible()
  await page.getByRole("button", { name: /Host/ }).click()
  await page.getByRole("option", { name: HOST }).click()
  await page.getByRole("button", { name: "Register on GitHub" }).click()

  await expect(page.getByText("App registered. Install it on an account next.")).toBeVisible()
  await expect(page.getByRole("heading", { name: `audit-test on ${HOST}` })).toBeVisible()
  await expect(page.getByText("A person owns this app")).toBeVisible()
  await expect(page.getByText(/octo-admin's personal GitHub account owns this app/)).toBeVisible()
  await expect(page.getByRole("link", { name: "Transfer on GitHub" })).toHaveAttribute(
    "href",
    `https://${HOST}/settings/apps/audit-test/advanced`,
  )

  await page.getByRole("button", { name: "Install on an account" }).click()
  await expect(page.getByText("Installation confirmed")).toBeVisible()
  await expect(page.getByText("octo-admin", { exact: true })).toBeVisible()
  await expect(page.getByText("Confirmed", { exact: true })).toBeVisible()
  // Installing authorized the admin's own account on the way.
  await expect(page.getByText("Connected as octo-admin.")).toBeVisible()
})

test("a member connects their own GitHub account and sees what it is for", async ({
  page,
  browser,
}) => {
  const member = await newMember(page, browser, "Bob")
  await playGitHub(member.page, () => bob)
  await member.page.goto("/x/github/connect")
  await expect(member.page.getByText(/Audit only reads from GitHub/)).toBeVisible()
  await member.page.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(member.page.getByText("Connected as bob.")).toBeVisible()
  await expect(member.page.getByText("In use")).toBeVisible()
  // Bob sees the public cards, not the private one: his account does not read the vault.
  const task = await newTask(
    page,
    unique("Bob reads"),
    `${address(pub, items.open!)} ${address(vault, items.secret!)}`,
  )
  await member.page.goto(`/p/${projectSlug}/t/${task.number}`)
  const previews = member.page.getByRole("list", { name: "Link previews" })
  await expect(previews.getByText(items.open!.title)).toBeVisible()
  // The same neutral line whether the item exists or not: nothing to connect, nothing named.
  await expect(previews.getByText("Link on GitHub")).toBeVisible()
  await expect(member.page.getByText(items.secret!.title)).toHaveCount(0)
  await member.context.close()
})

test("cards show every kind and state, long, right-to-left and with 30 labels", async ({
  page,
}) => {
  await playGitHub(page, () => octo)
  const all = [
    address(pub, items.open!),
    address(pub, items.completed!),
    address(pub, items.notPlanned!),
    address(pub, items.rtl!),
    address(pub, items.draft!),
    address(pub, items.review!),
    address(pub, items.merged!),
    address(pub, items.closedPull!),
    `https://${HOST}/acme/api`,
    address(vault, items.secret!),
  ]
  const task = await newTask(page, unique("Cards"), all.join(" "))
  await page.goto(`/p/${projectSlug}/t/${task.number}`)
  const cards = page.getByRole("list", { name: "Link previews" })
  const card = (title: string) => cards.locator("article").filter({ hasText: title })

  await expect(card(items.open!.title)).toContainText("Open")
  await expect(card(items.open!.title)).toContainText("acme/api #1")
  await expect(card(items.open!.title).locator(".gh-label")).toHaveCount(6)
  // A card keeps 20 labels (the host's limit): six show, the rest are counted.
  await expect(card(items.open!.title)).toContainText("+14")
  await expect(card(items.completed!.title)).toContainText("Closed as completed")
  await expect(card(items.notPlanned!.title)).toContainText("Closed as not planned")
  await expect(
    card(items.rtl!.title).getByRole("link", { name: items.rtl!.title }),
  ).toHaveAttribute("dir", "auto")
  await expect(card(items.draft!.title)).toContainText("Draft")
  await expect(card(items.review!.title)).toContainText("Checks passing")
  await expect(card(items.review!.title)).toContainText("Approved")
  await expect(card(items.review!.title)).toContainText("+120 −4 · 3")
  await expect(card(items.merged!.title)).toContainText("Merged")
  await expect(card(items.closedPull!.title)).toContainText("Closed")
  await expect(card(items.closedPull!.title)).toContainText("Checks failing")
  await expect(card("acme/api").first()).toBeVisible()
  // The admin's own account reads the private repository.
  await expect(card(items.secret!.title)).toBeVisible()

  // An issue's card makes a task that tracks it.
  await card(items.completed!.title).getByRole("button", { name: "Create task" }).click()
  const dialog = page.getByRole("dialog", { name: "Create a task from this item" })
  await expect(dialog.getByLabel("Title")).toHaveValue(items.completed!.title)
  await dialog.getByRole("button", { name: "Create" }).click()
  await expect(page.getByText("Task created", { exact: true })).toBeVisible()
})

test("someone who may not see a private card learns nothing of it, not even in the page's data", async ({
  page,
  browser,
}) => {
  const task = await newTask(page, unique("Private"), address(vault, items.secret!))
  const member = await newMember(page, browser, "Reader")
  const bodies: string[] = []
  member.page.on("response", (response) => {
    if (response.url().startsWith(BASE_URL) && response.request().resourceType() !== "image")
      void response.text().then(
        (text) => bodies.push(text),
        () => undefined,
      )
  })
  await member.page.goto(`/p/${projectSlug}/t/${task.number}`)
  await expect(
    member.page.getByRole("link", { name: "Connect your GitHub account to see it here" }),
  ).toBeVisible()
  expect(await member.page.content()).not.toContain(items.secret!.title)
  expect(bodies.join("\n")).not.toContain(items.secret!.title)
  await member.context.close()
})

test("a tracked issue moves its task to the chosen column after GitHub's webhook", async ({
  page,
}) => {
  const columns = (
    await api<ReadonlyArray<{ id: string; columns: ReadonlyArray<{ id: string; name: string }> }>>(
      page.request,
      "GET",
      `/api/projects/${projectId}/boards`,
    )
  )[0]!.columns
  const target = columns[1]!
  // Opening the settings saves nothing: a picker drawn again with its options is no change.
  const writes: Array<string> = []
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/component-settings/"))
      writes.push(request.url())
  })
  await page.goto(`/p/${projectSlug}/settings`)
  await expect(page.getByRole("button", { name: /Move it to/ })).toBeVisible()
  await page.waitForLoadState("networkidle")
  expect(writes).toEqual([])
  await page.getByRole("button", { name: /Move it to/ }).click()
  await page.getByRole("option", { name: target.name, exact: true }).click()
  await page.getByRole("button", { name: "Save" }).last().click()
  await expect
    .poll(
      async () =>
        (
          await api<{ values: Record<string, unknown> }>(
            page.request,
            "GET",
            `/api/component-settings/github/projects/${projectId}`,
          )
        ).values.finish_column,
    )
    .toBe(target.id)

  const title = unique("Tracks")
  const task = await newTask(page, title)
  await page.goto(`/p/${projectSlug}/t/${task.number}`)
  await page.getByLabel("Issue or pull request").fill(address(pub, items.tracked!))
  await page.getByLabel("Issue or pull request").press("Enter")
  const row = page.getByRole("list", { name: "Tracked issues and pull requests" })
  await expect(row.getByText(items.tracked!.title)).toBeVisible()
  await expect(row.getByText("Open", { exact: true })).toBeVisible()

  fake.touch(items.tracked!, { state: "CLOSED", stateReason: "COMPLETED" })
  await delivered("issues", {
    action: "closed",
    repository: fake.repoPayload(pub),
    issue: { number: items.tracked!.number, title: items.tracked!.title },
  })
  await expect
    .poll(async () => (await taskOf(page, task.id)).columnId, { timeout: 30_000 })
    .toBe(target.id)
  // The card follows without a reload.
  await expect(row.getByText("Closed as completed")).toBeVisible({ timeout: 30_000 })

  // Its card on the board carries the item's state, read out with the card.
  await page.goto(`/p/${projectSlug}/board`)
  const card = page.getByRole("listitem").filter({ hasText: title })
  await expect(card.locator('[data-task-mark="github:tracking"]')).toHaveAttribute(
    "title",
    "Issue closed",
  )
  await expect(card).toContainText("Issue closed")
})

test("the tracker of a private item may share its title with the task; others learn nothing of it", async ({
  page,
  browser,
}) => {
  const title = unique("Shares")
  const task = await newTask(page, title)
  await page.goto(`/p/${projectSlug}/t/${task.number}`)
  await page.getByLabel("Issue or pull request").fill(address(vault, items.secret!))
  await page.getByLabel("Issue or pull request").press("Enter")
  const list = page.getByRole("list", { name: "Tracked issues and pull requests" })
  await expect(list.getByText(items.secret!.title)).toBeVisible()
  const share = list.getByRole("switch", { name: "Share its title and assignees with the task" })
  await expect(share).not.toBeChecked()
  await expect(list.getByText(/everyone who can see the task \(\d+ people/)).toBeVisible()

  // Someone who may not see it: that something is tracked, not what, on the task and the board.
  const member = await newMember(page, browser, "Unshared")
  await member.page.goto(`/p/${projectSlug}/t/${task.number}`)
  await expect(member.page.getByText("An item you cannot see on GitHub")).toBeVisible()
  await expect(member.page.getByRole("switch")).toHaveCount(0)
  expect(await member.page.content()).not.toContain(items.secret!.title)
  await member.page.goto(`/p/${projectSlug}/board`)
  await expect(
    member.page
      .getByRole("listitem")
      .filter({ hasText: title })
      .locator('[data-task-mark="github:tracking"]'),
  ).toHaveCount(0)
  await member.context.close()

  // The switch's input is hidden behind its drawing; its label turns it, as a person would.
  await list.getByText("Share its title and assignees with the task").click()
  await expect(page.getByText("Its title and assignees are shared with the task")).toBeVisible()
  await expect(share).toBeChecked()
  await page.reload()
  await expect(
    page.getByRole("switch", { name: "Share its title and assignees with the task" }),
  ).toBeChecked()
})

test("tracking pauses, and says why, when the tracker's account loses access", async ({ page }) => {
  const task = await newTask(page, unique("Loses access"))
  await page.goto(`/p/${projectSlug}/t/${task.number}`)
  await page.getByLabel("Issue or pull request").fill(address(vault, items.secretTracked!))
  await page.getByLabel("Issue or pull request").press("Enter")
  await expect(
    page
      .getByRole("list", { name: "Tracked issues and pull requests" })
      .getByText(items.secretTracked!.title),
  ).toBeVisible()

  vault.collaborators.delete(octo.id)
  await delivered("member", {
    action: "removed",
    repository: fake.repoPayload(vault),
    member: { id: octo.id, login: octo.login },
  })
  await expect(page.getByText("Tracking is paused")).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/lost access to an item/)).toBeVisible()
  // The card is gone for the admin too: nothing of the item shows any more.
  await expect(page.getByText(items.secretTracked!.title)).toHaveCount(0, { timeout: 30_000 })

  // Access back: tracking resumes.
  vault.collaborators.add(octo.id)
  await delivered("member", {
    action: "added",
    repository: fake.repoPayload(vault),
    member: { id: octo.id, login: octo.login },
  })
  await expect(page.getByText("Tracking is paused")).toHaveCount(0, { timeout: 30_000 })
})

/**
 * Pictures of every place at 1440, 1024 and 375 px, light and dark, for review; only with
 * `E2E_GITHUB_SHOTS=<folder>`. They prove nothing on their own: the steps above do.
 */
test("pictures of the cards, a task's section, the set-up and an account", async ({
  page,
  browser,
}) => {
  const folder = process.env.E2E_GITHUB_SHOTS ?? ""
  test.skip(folder === "", "pictures only when asked for")
  test.setTimeout(600_000)
  await playGitHub(page, () => octo)
  const all = Object.values(items)
    .filter((item) => item !== items.secretTracked)
    .map((item) => address(item.title === items.secret!.title ? vault : pub, item))
  const task = await newTask(
    page,
    unique("Every card"),
    [...all, `https://${HOST}/acme/api`].join(" "),
  )
  await api(page.request, "POST", `/api/tasks/${task.id}/comments`, {
    body: paragraph(
      `${address(pub, items.review!)} ${address(pub, items.rtl!)} ${address(vault, items.secret!)}`,
    ),
  })
  await page.goto(`/p/${projectSlug}/t/${task.number}`)
  await page.getByLabel("Issue or pull request").fill(address(pub, items.open!))
  await page.getByLabel("Issue or pull request").press("Enter")
  await expect(page.getByText(/Tracking acme\/api#/)).toBeVisible()
  // A task tracking a private item: its tracker sees the sharing switch, others a quiet line.
  const secret = await newTask(page, unique("Private work"))
  await page.goto(`/p/${projectSlug}/t/${secret.number}`)
  await page.getByLabel("Issue or pull request").fill(address(vault, items.secret!))
  await page.getByLabel("Issue or pull request").press("Enter")
  await expect(page.getByRole("switch", { name: /Share its title/ })).toBeVisible()

  const member = await newMember(page, browser, "Viewer")
  const places: ReadonlyArray<readonly [string, Page, string]> = [
    ["task", page, `/p/${projectSlug}/t/${task.number}`],
    ["private-task", page, `/p/${projectSlug}/t/${secret.number}`],
    ["board", page, `/p/${projectSlug}/board`],
    ["list", page, `/p/${projectSlug}/list`],
    ["admin-settings", page, "/admin/x/github"],
    ["member-private-task", member.page, `/p/${projectSlug}/t/${secret.number}`],
    ["member-board", member.page, `/p/${projectSlug}/board`],
    ["setup", page, "/x/github/"],
    ["account", page, "/settings/x/github"],
    ["find", page, "/x/github/find?q=Stream"],
    ["member-task", member.page, `/p/${projectSlug}/t/${task.number}`],
    ["member-account", member.page, "/x/github/connect"],
  ]
  for (const [name, shown, path] of places) {
    for (const width of [1440, 1024, 375]) {
      for (const scheme of ["light", "dark"] as const) {
        await shown.setViewportSize({ width, height: width === 375 ? 812 : 900 })
        await shown.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" })
        await shown.goto(path)
        await shown.waitForLoadState("networkidle")
        await shown.waitForTimeout(800)
        await shown.screenshot({ path: `${folder}/${name}-${width}-${scheme}.png`, fullPage: true })
      }
    }
  }
  await member.context.close()
})
