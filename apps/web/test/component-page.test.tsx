/**
 * A component's page in the app's frame. A page declared `layout: "full"` draws its own header and
 * fills the content area, its height too; until its code is there the frame names the page, so a
 * loading page is never blank. Any other page gets the frame's header above it.
 */
import "../../../packages/web-core/test/dom.ts"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { render, settle } from "../../../packages/kit/test/dom.ts"
import { setAppDeps } from "../src/components/app-deps.ts"
import { ComponentPage } from "../src/components/component-page.tsx"
import { componentHost } from "../src/components/runtime.ts"

/** Its web module: each page writes what it is, the full one its own header. */
const SOURCE = `
const page = (html) => (element) => {
  element.innerHTML = html
  return { update() {}, unmount() { element.textContent = "" } }
}
export default {
  pages: {
    "/": page("<header><h1>Probe's own header</h1></header>"),
    "/notes": page("<p>The notes</p>"),
  },
}
`

let dir: string
const client = new QueryClient()

/** The page as the app's frame holds it. */
const show = (path: string) =>
  render(() => (
    <QueryClientProvider client={client}>
      <ComponentPage componentId="probe" path={path} search="" />
    </QueryClientProvider>
  ))

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "audit-component-page-"))
  await writeFile(join(dir, "web.js"), SOURCE)
  setAppDeps({ queryClient: client, navigate: () => {}, owner: null })
})

/** Turns the probe on: the host imports its module by its address, here the file's path. */
const turnOn = () =>
  componentHost.sync([
    {
      id: "probe",
      version: "1.0.0",
      name: "Probe",
      contributes: {
        pages: [
          { path: "/", title: { en: "Probe" }, layout: "full" },
          { path: "/notes", title: { en: "Notes" } },
        ],
      },
      permissionsPolicy: [],
      web: join(dir, "web.js"),
      style: null,
      availability: null,
    },
  ])

afterAll(async () => {
  componentHost.dispose()
  await rm(dir, { recursive: true, force: true })
})

/** Until the component is ready (its module loads on its own time). */
const ready = async () => {
  for (let tries = 0; componentHost.state("probe").get().status !== "ready"; tries++) {
    if (tries > 100)
      throw new Error(`the probe stayed ${componentHost.state("probe").get().status}`)
    await Bun.sleep(10)
  }
  await settle()
}

test("a full page draws its own header and fills the height; the frame names it while it loads", async () => {
  turnOn()
  const { container } = show("/")
  // Still loading: the frame's header says which page this is.
  expect(componentHost.state("probe").get().status).toBe("loading")
  expect([...container.querySelectorAll("h1")].map((heading) => heading.textContent)).toEqual([
    "Probe",
  ])
  await ready()
  // Ready: only the page's own header, and every box from the frame down to it takes the height.
  expect([...container.querySelectorAll("h1")].map((heading) => heading.textContent)).toEqual([
    "Probe's own header",
  ])
  let box = container.querySelector("header")?.parentElement ?? null
  const boxes: Array<string> = []
  for (; box !== null && box !== container; box = box.parentElement) boxes.push(box.className)
  expect(boxes.length).toBeGreaterThan(0)
  for (const name of boxes) expect(name.split(" ")).toEqual(expect.arrayContaining(["flex-1"]))
})

test("any other page gets the frame's header above it", async () => {
  await ready()
  const { container } = show("/notes")
  await settle()
  expect([...container.querySelectorAll("h1")].map((heading) => heading.textContent)).toEqual([
    "Notes",
  ])
  expect(container.textContent).toContain("The notes")
  expect(container.firstElementChild?.className.split(" ")).not.toContain("flex-1")
})
