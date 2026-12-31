import { expect, test, type Page } from "@playwright/test"
import { OWNER_STATE, api, enableGraph, unique } from "./helpers.ts"
import { requireWebGL2 } from "./support/webgl.ts"

test.use({ storageState: OWNER_STATE })

test.beforeEach(async ({ page }) => {
  await enableGraph(page.request)
})

const SPACE_ID = "018f0000-0000-7000-8000-000000000001"

interface CreatedDoc {
  readonly id: string
  readonly title: string
}

const createDoc = (page: Page, parentId: string, title: string) =>
  api<CreatedDoc>(page.request, "POST", "/api/docs", { parentId, title })

/** A doc made from Markdown; `[[Title]]` links resolve to the docs with those titles. */
const importDoc = (page: Page, parentId: string, title: string, markdown: string) =>
  api<CreatedDoc>(page.request, "POST", "/api/docs/import", { parentId, title, markdown })

const ARROWS = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"] as const

test("the local graph shows the doc's neighbours and opens one from the keyboard", async ({
  page,
}) => {
  const hub = await createDoc(page, SPACE_ID, unique("Graph hub"))
  const near = await importDoc(page, SPACE_ID, unique("Graph near"), `Back to [[${hub.title}]].`)
  // The drawing and its layout worker load with the first graph drawn, not before.
  const loaded: string[] = []
  page.on("request", (request) => {
    if (/\/(canvas|layout\.worker)-[\w-]+\.js$/.test(request.url())) loaded.push(request.url())
  })
  await page.goto(`/docs/${hub.id}`)
  await requireWebGL2(page)
  await expect(page.getByRole("tab", { name: "Graph", exact: true })).toBeVisible()
  expect(loaded).toEqual([])
  await page.getByRole("tab", { name: "Graph", exact: true }).click()

  const graph = page.getByRole("application", { name: `Graph of ${hub.title}` })
  await expect(graph).toHaveAttribute("data-node-count", "2")
  await expect(graph).toHaveAttribute("data-edge-count", "1")
  await expect(page.getByRole("list", { name: "Legend" })).toContainText("Docs 2")
  // A doc outside projects widens to the workspace's graph.
  await expect(page.getByRole("link", { name: "Open graph", exact: true })).toHaveAttribute(
    "href",
    "/x/graph",
  )
  await expect(graph).toHaveAttribute("data-layout", "done")
  expect(loaded.some((url) => url.includes("/canvas-"))).toBe(true)
  expect(loaded.some((url) => url.includes("/layout.worker-"))).toBe(true)

  // Home focuses the root; an arrow key moves to the neighbour; Enter opens it.
  await graph.focus()
  await graph.press("Home")
  await expect(
    page.getByRole("status").filter({ hasText: `Doc: ${hub.title}, 1 link` }),
  ).toHaveCount(1)
  for (const key of ARROWS) {
    await graph.press(key)
    if ((await graph.getAttribute("data-focused")) === near.id) break
  }
  await expect(graph).toHaveAttribute("data-focused", near.id)
  await expect(
    page.getByRole("status").filter({ hasText: `Doc: ${near.title}, 1 link` }),
  ).toHaveCount(1)
  await graph.press("Enter")
  await expect(page).toHaveURL(new RegExp(`/docs/${near.id}$`))

  // Two steps out reaches the doc linking the neighbour.
  const far = await importDoc(page, SPACE_ID, unique("Graph far"), `See [[${near.title}]].`)
  await page.goto(`/docs/${hub.id}`)
  await page.getByRole("tab", { name: "Graph", exact: true }).click()
  await expect(graph).toHaveAttribute("data-node-count", "2")
  await page
    .getByRole("radiogroup", { name: "Reach" })
    .locator("label", { hasText: "Links of links" })
    .click()
  await expect(graph).toHaveAttribute("data-node-count", "3")
  expect(far.id).not.toBe(near.id)
})

test("the local graph follows its panel's size and gives a node's menu from the keyboard", async ({
  page,
  context,
}) => {
  const hub = await createDoc(page, SPACE_ID, unique("Graph sized"))
  await importDoc(page, SPACE_ID, unique("Graph sized near"), `Back to [[${hub.title}]].`)
  await page.goto(`/docs/${hub.id}`)
  await requireWebGL2(page)
  await page.getByRole("tab", { name: "Graph", exact: true }).click()
  const graph = page.getByRole("application", { name: `Graph of ${hub.title}` })
  await expect(graph).toHaveAttribute("data-node-count", "2")
  const canvasWidth = () =>
    graph.evaluate((element) => element.querySelector("canvas")?.clientWidth ?? 0)
  const graphWidth = () => graph.evaluate((element) => element.clientWidth)
  const before = await graphWidth()
  await expect.poll(canvasWidth).toBe(before)

  // Widening the side panel resizes the drawing, not only the window would.
  const separator = page.getByRole("separator", { name: "Side pane" })
  const box = await separator.boundingBox()
  if (box === null) throw new Error("no side panel separator")
  await page.mouse.move(box.x + box.width / 2, box.y + 100)
  await page.mouse.down()
  await page.mouse.move(box.x - 120, box.y + 100, { steps: 6 })
  await page.mouse.up()
  const wider = await graphWidth()
  expect(wider).toBeGreaterThan(before)
  await expect.poll(canvasWidth).toBe(wider)

  // Shift+F10 on the focused node opens its menu; Copy link copies the doc's address.
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await graph.focus()
  await graph.press("Home")
  await graph.press("Shift+F10")
  await page.getByRole("menuitem", { name: "Copy link" }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toMatch(new RegExp(`/docs/${hub.id}$`))
})

test("the project graph lists the project's docs and filters by type", async ({ page }) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Graph project"),
  })
  const first = await createDoc(page, project.id, unique("Project graph one"))
  await importDoc(page, project.id, unique("Project graph two"), `Links [[${first.title}]].`)

  await page.goto(`/p/${project.slug}/board`)
  await requireWebGL2(page)
  await page
    .getByRole("navigation", { name: "Project views" })
    .getByRole("link", { name: "Graph" })
    .click()
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/x/graph/graph`))
  const graph = page.getByRole("application", { name: /^Graph of / })
  await expect(graph).toHaveAttribute("data-node-count", "2")
  await expect(graph).toHaveAttribute("data-edge-count", "1")

  await page.getByRole("list", { name: "Legend" }).locator("label", { hasText: "Docs" }).click()
  await expect(page.getByText("Nothing to show.")).toBeVisible()
  await expect(page).toHaveURL(/types=/)
  await page.getByRole("list", { name: "Legend" }).locator("label", { hasText: "Docs" }).click()
  await expect(graph).toHaveAttribute("data-node-count", "2")
})

test("unlinked items hide from the drawing, the list and the count, and stay hidden", async ({
  page,
}) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Graph unlinked"),
  })
  const hub = await createDoc(page, project.id, unique("Unlinked hub"))
  await importDoc(page, project.id, unique("Unlinked spoke"), `See [[${hub.title}]].`)
  await createDoc(page, project.id, unique("Unlinked alone"))

  await page.goto(`/p/${project.slug}/x/graph/graph`)
  await requireWebGL2(page)
  const graph = page.getByRole("application", { name: /^Graph of / })
  const hide = page.getByRole("switch", { name: "Hide unlinked items" })
  const heading = page.getByRole("heading", { level: 1 }).locator("..")
  await expect(graph).toHaveAttribute("data-node-count", "3")
  await expect(heading).toContainText("3 items")
  await expect(hide).not.toBeChecked()

  await page.getByText("Hide unlinked items").click()
  await expect(graph).toHaveAttribute("data-node-count", "2")
  await expect(heading).toContainText("2 items")

  // Remembered in this browser; the list leaves them out too.
  await page.reload()
  await expect(hide).toBeChecked()
  await expect(graph).toHaveAttribute("data-node-count", "2")
  await page.getByRole("radiogroup", { name: "View" }).locator("label", { hasText: "List" }).click()
  await expect(page.getByRole("region", { name: "Nodes" }).getByRole("listitem")).toHaveCount(2)
  await page.getByText("Hide unlinked items").click()
  await expect(page.getByRole("region", { name: "Nodes" }).getByRole("listitem")).toHaveCount(3)
  await expect(heading).toContainText("3 items")
})

test("where the browser cannot draw, the view is a list and says why", async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value(this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        return type === "webgl2" ? null : Reflect.apply(getContext, this, [type, ...rest])
      },
    })
  })
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Graph no WebGL"),
  })
  await createDoc(page, project.id, unique("Listed doc"))
  await page.goto(`/p/${project.slug}/x/graph/graph`)
  const view = page.getByRole("radiogroup", { name: "View" })
  await expect(view.getByRole("radio", { name: "List" })).toBeChecked()
  const drawn = view.getByRole("radio", { name: "Graph (this browser cannot draw it)" })
  await expect(drawn).toBeDisabled()
  await expect(drawn).not.toBeChecked()
  await expect(page.getByText("This browser cannot draw the graph, so it is listed.")).toBeVisible()
  await expect(page.getByRole("region", { name: "Nodes" }).getByRole("listitem")).toHaveCount(1)
})

test("the project graph lists the same nodes, finds one, and keeps a saved layout", async ({
  page,
}) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Graph layouts"),
  })
  const hub = await createDoc(page, project.id, unique("Layout hub"))
  const spoke = await importDoc(page, project.id, unique("Layout spoke"), `See [[${hub.title}]].`)
  const other = await importDoc(page, project.id, unique("Layout other"), `Also [[${hub.title}]].`)

  await page.goto(`/p/${project.slug}/x/graph/graph`)
  await requireWebGL2(page)
  const graph = page.getByRole("application", { name: /^Graph of / })
  await expect(graph).toHaveAttribute("data-node-count", "3")

  // The same content as a list: each node, its type, its links and what it links to.
  await page.getByRole("radiogroup", { name: "View" }).locator("label", { hasText: "List" }).click()
  await expect(page).toHaveURL(/view=list/)
  const list = page.getByRole("region", { name: "Nodes" })
  await expect(list.getByRole("listitem")).toHaveCount(3)
  await expect(list.getByRole("listitem").first()).toContainText(hub.title)
  await expect(list.getByRole("listitem").first()).toContainText("2 links")
  await expect(list.getByRole("listitem").first()).toContainText(spoke.title)
  const find = page.getByRole("searchbox", { name: "Search the graph" })
  const matches = page.locator("output.graph-matches")
  await find.fill(spoke.title)
  await expect(list.getByRole("listitem")).toHaveCount(1)
  await expect(matches).toHaveText("1 match")
  await find.fill("Nothing like it")
  await expect(matches).toHaveText("No matches")

  // Drawn again, Enter in the search centres and selects the first match, Enter the next one,
  // Shift+Enter the one before; typing moves nothing.
  await page
    .getByRole("radiogroup", { name: "View" })
    .locator("label", { hasText: "Graph" })
    .click()
  await find.fill("Layout")
  await expect(matches).toHaveText("3 matches")
  await expect(graph).not.toHaveAttribute("data-focused")
  await find.press("Enter")
  await expect(matches).toHaveText("1 of 3")
  await expect(graph).toHaveAttribute("data-focused", hub.id)
  await expect(
    page.getByRole("status").filter({ hasText: `Doc: ${hub.title}, 2 links` }),
  ).toHaveCount(1)
  await find.press("Enter")
  await expect(matches).toHaveText("2 of 3")
  await expect(graph).toHaveAttribute("data-focused", other.id)
  await find.press("Shift+Enter")
  await find.press("Shift+Enter")
  await expect(matches).toHaveText("3 of 3")
  await expect(graph).toHaveAttribute("data-focused", spoke.id)
  await expect(find).toBeFocused()

  // A saved layout keeps the filters and the places; it is there after a reload.
  await expect(graph).toHaveAttribute("data-layout", "done")
  await page.getByRole("button", { name: "Layout" }).click()
  await page.getByRole("menuitem", { name: "Save as new layout…" }).click()
  await page.getByRole("dialog").getByLabel("Name").fill("Spokes")
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click()
  await expect(page).toHaveURL(/layout=/)
  await page.reload()
  await expect(page.getByRole("button", { name: "Spokes" })).toBeVisible()
  await expect(graph).toHaveAttribute("data-node-count", "3")
  await expect(graph).toHaveAttribute("data-layout", "done")

  await page.getByRole("button", { name: "Spokes" }).click()
  await page.getByRole("menuitem", { name: "Rename…" }).click()
  await page.getByRole("dialog").getByLabel("Name").fill("Hub and spokes")
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click()
  await expect(page.getByRole("button", { name: "Hub and spokes" })).toBeVisible()
  await page.getByRole("button", { name: "Hub and spokes" }).click()
  await page.getByRole("menuitem", { name: "Delete…" }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click()
  await expect(page).not.toHaveURL(/layout=/)
  await expect(page.getByRole("button", { name: "Layout" })).toBeVisible()
})

test("an unlinked mention becomes a wikilink in one click", async ({ page }) => {
  const target = await createDoc(page, SPACE_ID, unique("Quarterly roadmap"))
  const source = await importDoc(
    page,
    SPACE_ID,
    unique("Weekly notes"),
    `We went through the ${target.title.toLowerCase()} today.`,
  )
  await page.goto(`/docs/${target.id}`)
  await requireWebGL2(page)
  // Before the mention is linked, the doc's graph holds the doc alone.
  await page.getByRole("tab", { name: "Graph", exact: true }).click()
  const graph = page.getByRole("application", { name: `Graph of ${target.title}` })
  await expect(graph).toHaveAttribute("data-node-count", "1")
  await page.getByRole("tab", { name: "Backlinks" }).click()

  const unlinked = page.getByRole("region", { name: "Unlinked mentions" })
  await expect(unlinked.getByRole("link", { name: source.title })).toBeVisible()
  await expect(unlinked.locator("mark")).toHaveText(target.title.toLowerCase())
  await unlinked.getByRole("button", { name: `Link the mention in ${source.title}` }).click()

  await expect(unlinked.getByRole("link", { name: source.title })).toHaveCount(0)
  const linked = page.getByRole("region", { name: "Linked mentions" })
  await expect(linked.getByRole("link", { name: source.title })).toBeVisible()
  // The one click links the two docs in the graph too.
  await page.getByRole("tab", { name: "Graph", exact: true }).click()
  await expect(graph).toHaveAttribute("data-node-count", "2")
  await expect(graph).toHaveAttribute("data-edge-count", "1")

  const response = await page.request.get(`/api/docs/${source.id}/export/md?mode=lossless`)
  expect(await response.text()).toContain(
    `[[${target.title}|${target.title.toLowerCase()}]]<!--audit:doc:${target.id}-->`,
  )
})

test("a folder linked by name is a node of the graph, linked to its source", async ({ page }) => {
  const project = await api<{ readonly id: string; readonly slug: string }>(
    page.request,
    "POST",
    "/api/projects",
    { name: unique("Graph places") },
  )
  const folder = await api<CreatedDoc>(page.request, "POST", "/api/folders", {
    parentId: project.id,
    title: unique("Graph folder"),
  })
  const source = await importDoc(
    page,
    project.id,
    unique("Links places"),
    `See [[${project.slug}/${folder.title}]] and [[${project.slug}/]].\n`,
  )
  const nodes = async (root: string) =>
    (
      await api<{ readonly nodes: ReadonlyArray<{ readonly id: string }> }>(
        page.request,
        "GET",
        `/api/components/graph/graph?root=${root}`,
      )
    ).nodes.map((node) => node.id)
  await expect.poll(() => nodes(folder.id)).toEqual(expect.arrayContaining([folder.id, source.id]))
})
