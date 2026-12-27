import "../../../test/dom.ts"
import { afterEach, beforeAll, expect, test } from "bun:test"
import { cleanup } from "@testing-library/react"
import { i18n } from "@audit/web-core/i18n"
import { keys } from "@audit/web-core/queries"
import { renderWithProviders } from "../../../test/render.tsx"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { ActivitySection } = await import("./activity.tsx")

beforeAll(() => i18n.loadAndActivate({ locale: "en", messages: {} }))
afterEach(cleanup)

test("activity times are in the profile time zone, not the browser's", async () => {
  const view = await renderWithProviders(
    <ActivitySection
      entries={[
        {
          id: "a1",
          action: "task.created",
          actorId: null,
          createdAt: new Date("2026-12-28T15:00:00Z"),
          diff: null,
        },
      ]}
    />,
    {
      seed: (queryClient) =>
        queryClient.setQueryData(keys.session, { timezone: "Asia/Tokyo" } as never),
    },
  )
  // 15:00 UTC is past midnight in Tokyo.
  expect(view.getByText("Dec 29, 2026, 12:00 AM")).toBeTruthy()
})
