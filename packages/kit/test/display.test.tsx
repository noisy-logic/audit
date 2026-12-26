import { describe, expect, test } from "bun:test"
import { AvatarGroup } from "../src/avatar.tsx"
import { StatusDot } from "../src/badge.tsx"
import { Banner } from "../src/banner.tsx"
import { ErrorState } from "../src/empty.tsx"
import { Sparkline } from "../src/metric.tsx"
import { SettingsRow, SettingsSection } from "../src/settings.tsx"
import { VirtualList } from "../src/virtual-list.tsx"
import { render } from "./dom.ts"

describe("display components", () => {
  test("colour never carries meaning alone: dots, sparklines and avatar overflow have names", () => {
    const { screen } = render(() => (
      <>
        <StatusDot tone="danger" label="Down" />
        <Sparkline points={[1, 3, 2]} label="Rising from 1 to 3" />
        <AvatarGroup people={[{ name: "Ana" }, { name: "Bruno" }, { name: "Chen" }]} max={2} />
      </>
    ))
    expect(screen.getByText("Down").className).toContain("sr-only")
    expect(screen.getByRole("img", { name: "Rising from 1 to 3" })).toBeTruthy()
    expect(screen.getByRole("img", { name: "1 more" }).textContent).toBe("+1")
  })

  test("banners and error states are announced; the retry and dismiss buttons work", async () => {
    let retried = 0
    let dismissed = 0
    const { screen, user } = render(() => (
      <>
        <Banner tone="danger" onDismiss={() => dismissed++}>
          Email delivery is failing
        </Banner>
        <ErrorState title="Members could not be loaded" onRetry={() => retried++} />
      </>
    ))
    expect(screen.getAllByRole("alert")).toHaveLength(2)
    await user.click(screen.getByRole("button", { name: "Try again" }))
    await user.click(screen.getByRole("button", { name: "Dismiss" }))
    expect([retried, dismissed]).toEqual([1, 1])
  })

  test("a settings section titles its rows from above; each label names its control", () => {
    const { screen } = render(() => (
      <SettingsSection title="Notifications">
        <SettingsRow label="Reply-to address" description="Replies go here." for="reply">
          <input id="reply" />
        </SettingsRow>
      </SettingsSection>
    ))
    expect(screen.getByRole("heading", { name: "Notifications" })).toBeTruthy()
    expect(screen.getByRole("textbox", { name: "Reply-to address" })).toBeTruthy()
  })

  test("a virtual list keeps the position of each rendered row among all of them", () => {
    const items = Array.from({ length: 1000 }, (_, index) => `Event ${index + 1}`)
    const { screen } = render(() => (
      <VirtualList items={items} label="Audit events">
        {(item) => <span>{item}</span>}
      </VirtualList>
    ))
    const rows = screen.queryAllByRole("listitem")
    expect(rows.length).toBeLessThan(100)
    for (const row of rows) expect(row.getAttribute("aria-setsize")).toBe("1000")
  })
})
