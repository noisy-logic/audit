import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { Tabs } from "../src/tabs.tsx"
import { expectFocus, render } from "./dom.ts"

const items = [
  { value: "overview", label: "Overview", content: <p>Overview panel</p> },
  { value: "activity", label: "Activity", count: 24, content: <p>Activity panel</p> },
  { value: "archived", label: "Archived", disabled: true, content: <p>Archived panel</p> },
  { value: "settings", label: "Settings", content: <p>Settings panel</p> },
]

describe("Tabs", () => {
  for (const variant of ["underline", "segmented"] as const) {
    test(`${variant}: arrows move and show a tab, skipping disabled ones; Home and End jump`, async () => {
      const [value, setValue] = createSignal("overview")
      const { screen, user } = render(() => (
        <Tabs
          variant={variant}
          label="Sections"
          items={items}
          value={value()}
          onChange={setValue}
        />
      ))
      expect(screen.getByRole("tablist", { name: "Sections" })).toBeTruthy()
      await user.tab()
      expectFocus(screen.getByRole("tab", { name: "Overview" }))
      await user.keyboard("{ArrowRight}")
      expect(value()).toBe("activity")
      expect(screen.getByRole("tabpanel").textContent).toBe("Activity panel")
      await user.keyboard("{ArrowRight}")
      expect(value()).toBe("settings")
      await user.keyboard("{Home}")
      expect(value()).toBe("overview")
      await user.keyboard("{End}")
      expectFocus(screen.getByRole("tab", { name: "Settings" }))
    })
  }

  test("icons only: each tab keeps its label as its name, and the arrows still move", async () => {
    const Glyph = () => <svg />
    const [value, setValue] = createSignal("overview")
    const { screen, user } = render(() => (
      <Tabs
        label="Sections"
        iconsOnly
        items={items.map((item) => ({ ...item, icon: Glyph }))}
        value={value()}
        onChange={setValue}
      />
    ))
    expect(screen.getByRole("tab", { name: "Overview" }).textContent).toBe("")
    await user.click(screen.getByRole("tab", { name: "Activity" }))
    expect(value()).toBe("activity")
    await user.keyboard("{ArrowRight}")
    expect(value()).toBe("settings")
  })
})
