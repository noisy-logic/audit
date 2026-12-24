import "../../../test/dom.ts"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { cleanup, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { EnabledComponent } from "@audit/domain/components/schema"
import type { Me } from "@audit/domain/identity/schema"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { componentsKey } from "../../lib/extensions/enabled.ts"
import { sessionQuery } from "../../lib/queries.ts"
import { renderWithProviders } from "../../../test/render.tsx"

const { ComponentPage } = await import("./component-page.tsx")
const { ComponentDocBlock } = await import("./doc-block.tsx")
const { loadLimits } = await import("./loader.ts")

const page = () => within(document.body)

const me = {
  userId: "u_1",
  email: "olivia@example.test",
  displayName: "Olivia",
  title: null,
  role: "owner",
  timezone: "America/Sao_Paulo",
  locale: null,
  twoFactorEnabled: false,
  twoFactorRequired: false,
  workspace: {
    name: "W",
    defaultLocale: "en",
    defaultTheme: "light",
    accentColor: "#4f46e5",
    membersCanInvite: true,
    editorSourceMode: false,
  },
  editor: { sourceMode: false, vimKeys: false },
} as unknown as Me

let dir: string
let files = 0

/** A web module as the builder would ship it, reading React from the app's runtime. */
const webModule = async (body: string) => {
  const path = join(dir, `web-${files++}.js`)
  await writeFile(
    path,
    `const runtime = globalThis.__auditComponentRuntime
const { createElement: h } = runtime.modules["react"]
${body}`,
  )
  return path
}

const component = (web: string | null, id = "t"): EnabledComponent => ({
  id,
  version: "1.0.0",
  name: "Tester",
  contributes: {
    pages: [
      { path: "/", title: "Tester" },
      { path: "/notes/:id", title: { en: "Note", "pt-BR": "Nota" } },
    ],
    docBlocks: [{ type: "card", title: "Card" }],
  },
  permissionsPolicy: [],
  web,
  style: null,
})

const renderPage = (components: ReadonlyArray<EnabledComponent>, route: string, rest: string) =>
  renderWithProviders(<ComponentPage componentId="t" rest={rest} />, {
    route,
    seed: (queryClient) => {
      queryClient.setQueryData(sessionQuery.queryKey, me)
      queryClient.setQueryData(componentsKey, components)
    },
  })

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "component-host-"))
})
afterAll(() => rm(dir, { recursive: true, force: true }))
afterEach(() => {
  cleanup()
  loadLimits.timeoutMs = 15_000
})

describe("a component's page", () => {
  test("gets its params, query and host: the reader's time zone and the app's runtime", async () => {
    const web = await webModule(`
export default {
  pages: {
    "/notes/:id": ({ params, search }) => {
      const host = runtime.useHost()
      return h("p", null, \`note \${params.id} from \${search.get("from")} in \${host.timezone} at \${host.href("/")}\`)
    },
  },
}`)
    await renderPage([component(web)], "/x/t/notes/7?from=list", "/notes/7")
    expect(await page().findByText("note 7 from list in America/Sao_Paulo at /x/t")).toBeDefined()
    expect(document.querySelector('[data-audit-component="t"]')).not.toBeNull()
    await waitFor(() => expect(document.title).toBe("Note · Tester"))
  })

  test("a module that does not load fails readably, and loads on retry", async () => {
    const web = join(dir, "later.js")
    await renderPage([component(web)], "/x/t", "/")
    const failure = await page().findByRole("alert")
    expect(failure.textContent).toContain("Tester could not load")
    await writeFile(web, `export default { pages: { "/": () => "loaded on retry" } }`)
    await userEvent.click(page().getByRole("button", { name: "Try again" }))
    expect(await page().findByText("loaded on retry")).toBeDefined()
  })

  test("a module that takes too long is given up on", async () => {
    loadLimits.timeoutMs = 50
    const web = await webModule(`await new Promise(() => {})\nexport default {}`)
    await renderPage([component(web)], "/x/t", "/")
    const failure = await page().findByRole("alert")
    expect(failure.textContent).toContain("did not load within")
  })

  test("a page that throws is caught by the component's own boundary and retried", async () => {
    const web = await webModule(`
export default {
  pages: {
    "/": () => {
      if (globalThis.fixedByTest !== true) throw new Error("first render fails")
      return h("p", null, "rendered after retry")
    },
  },
}`)
    await renderPage([component(web)], "/x/t", "/")
    expect(await page().findByText("first render fails")).toBeDefined()
    ;(globalThis as { fixedByTest?: boolean }).fixedByTest = true
    await userEvent.click(page().getByRole("button", { name: "Try again" }))
    expect(await page().findByText("rendered after retry")).toBeDefined()
  })

  test("says so when it is turned off while open, and follows a new version", async () => {
    const first = await webModule(
      `export default { pages: { "/": () => h("p", null, "version one") } }`,
    )
    const second = await webModule(
      `export default { pages: { "/": () => h("p", null, "version two") } }`,
    )
    const { queryClient } = await renderPage([component(first)], "/x/t", "/")
    expect(await page().findByText("version one")).toBeDefined()

    queryClient.setQueryData(componentsKey, [component(second)])
    expect(await page().findByText("version two")).toBeDefined()

    queryClient.setQueryData(componentsKey, [])
    expect(await page().findByText("Tester was turned off")).toBeDefined()
  })

  test("an address the component has no page for is not found", async () => {
    await renderPage([component(null)], "/x/t/nowhere", "/nowhere")
    expect(await page().findByText("Tester has no page at this address.")).toBeDefined()
  })
})

describe("a component's doc block", () => {
  const renderBlock = (components: ReadonlyArray<EnabledComponent>, language: string) =>
    renderWithProviders(
      <ComponentDocBlock
        portalKey="b"
        language={language}
        source="card text"
        editable={false}
        onChange={() => undefined}
      />,
      {
        seed: (queryClient) => {
          queryClient.setQueryData(sessionQuery.queryKey, me)
          queryClient.setQueryData(componentsKey, components)
        },
      },
    )

  test("renders through the component, with its source", async () => {
    const web = await webModule(
      `export default { docBlocks: { card: ({ source }) => h("strong", null, "card: " + source) } }`,
    )
    await renderBlock([component(web)], "t.card")
    expect(await page().findByText("card: card text")).toBeDefined()
  })

  test("shows its source while the component is missing, and beside the failure when it breaks", async () => {
    await renderBlock([], "t.card")
    expect(page().getByText("card text").closest("pre")).not.toBeNull()
    cleanup()

    const web = await webModule(
      `export default { docBlocks: { card: () => { throw new Error("block broke") } } }`,
    )
    await renderBlock([component(web)], "t.card")
    const failure = await page().findByRole("alert")
    expect(failure.textContent).toContain("block broke")
    expect(page().getByText("card text").closest("pre")).not.toBeNull()
  })
})
