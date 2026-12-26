import "../../../test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import { cleanup, within } from "@testing-library/react"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { componentsKey } from "@audit/web-core/extensions/enabled"
import { renderWithProviders } from "../../../test/render.tsx"

// Dynamic: the Lingui macro mock in test/dom.ts must be installed before the import graph loads.
const { ComponentSettings } = await import("./component-settings.tsx")

afterEach(cleanup)

const mail: EnabledComponent = {
  id: "mail",
  version: "1.0.0",
  name: "Mail",
  contributes: { pages: [{ path: "/", title: "Mail" }] },
  permissionsPolicy: [],
  web: null,
  style: null,
}

test("an enabled component without that settings page is not found, not turned off", async () => {
  await renderWithProviders(<ComponentSettings componentId="mail" panel="workspace" />, {
    seed: (queryClient) => queryClient.setQueryData(componentsKey, [mail]),
  })
  const page = within(document.body)
  expect(await page.findByText("No such settings")).toBeDefined()
  expect(page.queryByText(/was turned off/)).toBeNull()
})
