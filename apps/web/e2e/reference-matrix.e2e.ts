import { expect, test, type Locator, type Page } from "@playwright/test"
import { CALENDAR_API, OWNER_STATE, api, enableCalendar, unique } from "./helpers.ts"

// Rows of the cross-reference review that no other spec covered: links from chat, event
// descriptions and doc comments recorded as backlinks and listed with a label, a task's "Linked
// from", Copy link on doc links, tag rows and backlinks, links to a folder and to a project by
// name, and links to archived places.

test.use({ storageState: OWNER_STATE })

interface Created {
  readonly id: string
  readonly title: string
}
interface Channel {
  readonly id: string
  readonly name: string
  readonly version: number
}
interface BacklinkGroup {
  readonly type: string
  readonly items: ReadonlyArray<{ readonly sourceId: string; readonly sourceTitle: string }>
}

const wikilink = (target: Created, type = "doc") => ({
  type: "wikilink",
  attrs: { targetType: type, targetId: target.id, anchor: null, alias: null, title: target.title },
})

const richDoc = (...inline: ReadonlyArray<unknown>) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "See " }, ...inline] }],
})

const setup = async (page: Page) => {
  const project = await api<{ readonly id: string; readonly slug: string }>(
    page.request,
    "POST",
    "/api/projects",
    { name: unique("Matrix project") },
  )
  const target = await api<Created>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Matrix target"),
  })
  return { slug: project.slug, project, target }
}

const backlinksOf = (page: Page, id: string) =>
  api<ReadonlyArray<BacklinkGroup>>(page.request, "GET", `/api/entities/${id}/backlinks`)

test("links from chat, an event description and a doc comment are backlinks with a label", async ({
  page,
}) => {
  await enableCalendar(page.request)
  const { slug, project, target } = await setup(page)
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: unique("matrix room").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
    body: richDoc(wikilink(target)),
  })

  const calendars = await api<ReadonlyArray<{ readonly id: string; readonly projectId: string }>>(
    page.request,
    "GET",
    `${CALENDAR_API}/calendars`,
  )
  const calendar = calendars.find((c) => c.projectId === project.id)
  if (calendar === undefined) throw new Error("project calendar was not created")
  const start = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000)
  const eventTitle = unique("Matrix event")
  await api(page.request, "POST", `${CALENDAR_API}/calendars/${calendar.id}/events`, {
    title: eventTitle,
    description: richDoc({
      type: "mention",
      attrs: { id: target.id, type: "doc", label: target.title },
    }),
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 3_600_000).toISOString(),
    allDay: false,
    timezone: "UTC",
    rrule: null,
    location: "",
    attendees: [],
    reminders: [],
  })

  const commented = await api<Created>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Commented on"),
  })
  await api(page.request, "POST", `/api/docs/${commented.id}/comments`, {
    body: richDoc(wikilink(target)),
  })

  await expect
    .poll(async () =>
      (await backlinksOf(page, target.id))
        .filter((group) => group.items.length > 0)
        .map((group) => group.type)
        .toSorted(),
    )
    .toEqual(["comment", "event", "message"])

  await page.goto(`/p/${slug}/docs/${target.id}`)
  const mentions = page.getByRole("region", { name: "Linked mentions" })
  await expect(mentions.getByRole("link", { name: new RegExp(`#${channel.name}`) })).toBeVisible()
  await expect(mentions.getByRole("link", { name: eventTitle })).toBeVisible()
  await expect(mentions.getByRole("link", { name: `Comment on ${commented.title}` })).toBeVisible()
})

test("a task's Linked from lists the doc linking it as a link", async ({ page }) => {
  const { slug, project } = await setup(page)
  const [board] = await api<ReadonlyArray<{ readonly id: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  const task = await api<Created & { readonly ref: string; readonly number: number }>(
    page.request,
    "POST",
    `/api/boards/${board.id}/tasks`,
    { title: unique("Matrix task") },
  )
  const source = await api<Created>(page.request, "POST", "/api/docs/import", {
    parentId: project.id,
    title: unique("Links the task"),
    markdown: `Work on ${task.ref}.\n`,
  })
  await page.goto(`/p/${slug}/t/${task.number}`)
  await expect(page.getByRole("link", { name: source.title })).toBeVisible()
})

test("Copy link on a doc link in reading view, a tag row and a backlink row", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const { slug, project, target } = await setup(page)
  const tag = unique("matrix").toLowerCase().replaceAll(" ", "-")
  const source = await api<Created>(page.request, "POST", "/api/docs/import", {
    parentId: project.id,
    title: unique("Matrix source"),
    markdown: `Read [[${target.title}]] #${tag}\n`,
  })
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
  const copyLink = async (element: Locator) => {
    await element.click({ button: "right" })
    await page.getByRole("menuitem", { name: "Copy link" }).click()
  }

  await page.goto(`/p/${slug}/docs/${source.id}`)
  await page.getByRole("button", { name: /Switch to reading view/ }).click()
  await copyLink(page.locator(".ProseMirror [data-link-chip]", { hasText: target.title }))
  await expect.poll(clipboard).toMatch(new RegExp(`/docs/${target.id}$`))

  await page.goto(`/tags`)
  await copyLink(
    page.getByRole("navigation", { name: "Tags" }).getByRole("link", { name: `#${tag}` }),
  )
  await expect.poll(clipboard).toMatch(new RegExp(`/tags\\?tag=${tag}$`))

  await page.goto(`/p/${slug}/docs/${target.id}`)
  const mentions = page.getByRole("region", { name: "Linked mentions" })
  await copyLink(mentions.getByRole("link", { name: source.title }))
  await expect.poll(clipboard).toMatch(new RegExp(`/docs/${source.id}$`))
})

test("a folder and the project linked by name are backlinks and graph nodes", async ({ page }) => {
  const { slug, project } = await setup(page)
  const folder = await api<Created>(page.request, "POST", "/api/folders", {
    parentId: project.id,
    title: unique("Matrix folder"),
  })
  const source = await api<Created>(page.request, "POST", "/api/docs/import", {
    parentId: project.id,
    title: unique("Links places"),
    markdown: `See [[${slug}/${folder.title}]] and [[${slug}/]].\n`,
  })
  const sources = async (id: string) =>
    (await backlinksOf(page, id)).flatMap((group) => group.items.map((item) => item.sourceId))
  await expect.poll(() => sources(folder.id)).toContain(source.id)
  await expect.poll(() => sources(project.id)).toContain(source.id)
  const graph = await api<{ readonly nodes: ReadonlyArray<{ readonly id: string }> }>(
    page.request,
    "GET",
    `/api/graph?root=${folder.id}`,
  )
  expect(graph.nodes.map((node) => node.id)).toEqual(expect.arrayContaining([folder.id, source.id]))
})

test("links to an archived channel still open it", async ({ page }) => {
  const { slug, project } = await setup(page)
  const room = unique("matrix archive").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: room,
    kind: "public",
  })
  const note = await api<Created>(page.request, "POST", "/api/docs/import", {
    parentId: project.id,
    title: unique("Links an archive"),
    markdown: `Old talk in [[~${room}]].\n`,
  })
  await api(page.request, "POST", `/api/chat/channels/${channel.id}/archive`, {})
  await page.goto(`/p/${slug}/docs/${note.id}`)
  await page.locator(".ProseMirror [data-link-chip]", { hasText: room }).click()
  await expect(page).toHaveURL(new RegExp(`/c/${channel.id}`))
})
