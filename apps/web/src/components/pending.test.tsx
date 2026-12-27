import "../../test/dom.ts"
import { afterEach, beforeAll, expect, test } from "bun:test"
import { cleanup } from "@testing-library/react"
import { i18n } from "@audit/web-core/i18n"
import { reportServerReachable } from "@audit/web-core/connection"
import { renderWithProviders } from "../../test/render.tsx"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { Pending } = await import("./feedback.tsx")

beforeAll(() => i18n.loadAndActivate({ locale: "en", messages: {} }))
afterEach(() => {
  cleanup()
  reportServerReachable(true)
})

test("a page still loading shows its skeleton online, and says it is offline otherwise", async () => {
  const online = await renderWithProviders(
    <Pending>
      <p>Skeleton rows</p>
    </Pending>,
  )
  expect(online.getByText("Skeleton rows")).toBeTruthy()
  cleanup()

  reportServerReachable(false)
  const offline = await renderWithProviders(
    <Pending>
      <p>Skeleton rows</p>
    </Pending>,
  )
  expect(offline.queryByText("Skeleton rows")).toBeNull()
  expect(offline.getByText("You are offline")).toBeTruthy()
})
