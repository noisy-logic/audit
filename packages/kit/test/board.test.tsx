import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { Avatar } from "../src/avatar.tsx"
import { BoardCard, BoardColumn } from "../src/board.tsx"
import { render } from "./dom.ts"

describe("BoardColumn", () => {
  test("names itself, says when it is over its limit and expands from the keyboard", async () => {
    const [collapsed, setCollapsed] = createSignal(true)
    const { screen, user } = render(() => (
      <BoardColumn
        title="In progress"
        count={4}
        limit={3}
        collapsed={collapsed()}
        onCollapsedChange={setCollapsed}
      >
        <p>Card</p>
      </BoardColumn>
    ))
    const expand = screen.getByRole("button", { name: "Expand In progress" })
    expand.focus()
    await user.keyboard("{Enter}")
    expect(collapsed()).toBe(false)
    expect(screen.getByRole("region", { name: "In progress" }).textContent).toContain(
      "over the limit",
    )
  })

  test("an empty column says so", () => {
    const { screen } = render(() => <BoardColumn title="Blocked" count={0} />)
    expect(screen.getByText("No tasks")).toBeTruthy()
  })
})

describe("BoardCard", () => {
  test("its title is the link; counts and priority are read in words", () => {
    const { screen } = render(() => (
      <BoardCard
        taskKey="WEB-128"
        title="Move the pricing table"
        href="#web-128"
        priority="urgent"
        comments={4}
        checklist={{ done: 3, total: 5 }}
        due={{ text: "12 Mar", overdue: true }}
      />
    ))
    expect(screen.getByRole("link", { name: "Move the pricing table" }).getAttribute("href")).toBe(
      "#web-128",
    )
    expect(screen.getByRole("img", { name: "Priority: urgent" })).toBeTruthy()
    expect(screen.getByText("4 comments")).toBeTruthy()
    expect(screen.getByText("3 of 5 checklist items done")).toBeTruthy()
    expect(screen.getByText(", overdue")).toBeTruthy()
  })
})

describe("Avatar", () => {
  test("one letter at every size, so a person reads the same everywhere; the same name, the same tint", () => {
    const { screen } = render(() => (
      <>
        <Avatar name="Ana Maria Ribeiro" size="xs" />
        <Avatar name="Ana Maria Ribeiro" size="sm" />
        <Avatar name="Ana Maria Ribeiro" />
      </>
    ))
    const [xs, sm, base] = screen.getAllByRole("img", { name: "Ana Maria Ribeiro" })
    expect([xs?.textContent, sm?.textContent]).toEqual(["A", "A"])
    const tint = (element: Element | undefined) =>
      [...(element?.closest("span.rounded-full")?.classList ?? [])].find((name) =>
        name.startsWith("bg-avatar"),
      )
    expect(tint(xs)).toBeDefined()
    expect(tint(sm)).toBe(tint(base))
  })
})
