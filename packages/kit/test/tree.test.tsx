import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { Tree, type TreeMove, type TreeNode } from "../src/tree.tsx"
import { expectFocus, focused, render } from "./dom.ts"

const nodes: ReadonlyArray<TreeNode> = [
  {
    id: "handbook",
    label: "Handbook",
    children: [
      { id: "onboarding", label: "Onboarding" },
      { id: "oncall", label: "On-call" },
    ],
  },
  { id: "projects", label: "Projects", children: [] },
  { id: "readme", label: "Read me" },
]

const setup = () => {
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set())
  const [selected, setSelected] = createSignal<string>()
  const moves: Array<TreeMove> = []
  const view = render(() => (
    <Tree
      label="Vault"
      nodes={nodes}
      expanded={expanded()}
      onExpandedChange={setExpanded}
      selected={selected()}
      onSelect={setSelected}
      onMove={(move) => moves.push(move)}
    />
  ))
  const item = (name: string) => view.screen.getByRole("treeitem", { name })
  return { ...view, expanded, selected, moves, item }
}

describe("Tree", () => {
  test("one tab stop; ↑/↓ move, → opens then enters, ← closes then goes up", async () => {
    const { screen, user, item, expanded } = setup()
    expect(screen.getByRole("tree", { name: "Vault" })).toBeTruthy()
    await user.tab()
    expectFocus(item("Handbook"))
    await user.keyboard("{ArrowRight}")
    expect(expanded().has("handbook")).toBe(true)
    expect(item("Handbook").getAttribute("aria-expanded")).toBe("true")
    await user.keyboard("{ArrowRight}")
    expectFocus(item("Onboarding"))
    expect(item("Onboarding").getAttribute("aria-level")).toBe("2")
    await user.keyboard("{ArrowDown}")
    expectFocus(item("On-call"))
    await user.keyboard("{ArrowLeft}")
    expectFocus(item("Handbook"))
    await user.keyboard("{ArrowLeft}")
    expect(expanded().has("handbook")).toBe(false)
    await user.keyboard("{End}")
    expectFocus(item("Read me"))
    await user.keyboard("{Home}")
    expectFocus(item("Handbook"))
    await user.keyboard("r")
    expectFocus(item("Read me"))
  })

  test("Enter selects; Alt+arrows move the focused row", async () => {
    const { user, item, selected, moves } = setup()
    await user.tab()
    await user.keyboard("{End}{Enter}")
    expect(selected()).toBe("readme")
    expect(item("Read me").getAttribute("aria-selected")).toBe("true")
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}")
    expect(moves).toEqual([{ id: "readme", parent: null, index: 1 }])
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}")
    expect(moves[1]).toEqual({ id: "readme", parent: "projects", index: 0 })
    expect(focused()?.textContent).toContain("Read me")
  })
})
