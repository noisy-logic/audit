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

  test("a name in a right-to-left script reads in its own direction, open or collapsed", () => {
    const [collapsed, setCollapsed] = createSignal(false)
    const { screen } = render(() => (
      <BoardColumn
        title="قيد التنفيذ"
        count={1}
        collapsed={collapsed()}
        onCollapsedChange={setCollapsed}
      />
    ))
    expect(screen.getByRole("heading", { name: "قيد التنفيذ" }).getAttribute("dir")).toBe("auto")
    setCollapsed(true)
    expect(screen.getByText("قيد التنفيذ").getAttribute("dir")).toBe("auto")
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

  test("an overdue date has its own sign, not only its colour", () => {
    const { container } = render(() => (
      <>
        <BoardCard taskKey="WEB-1" title="Late" due={{ text: "12 Mar", overdue: true }} />
        <BoardCard taskKey="WEB-2" title="On time" due={{ text: "12 Mar" }} />
      </>
    ))
    const [late, onTime] = [...container.querySelectorAll("article")].map(
      (card) => card.querySelector("svg.lucide")?.getAttribute("class") ?? "",
    )
    expect(late).not.toBe(onTime)
  })

  test("while selecting, the box sits before the key, and the people stay beside the menu", () => {
    const { screen } = render(() => (
      <BoardCard
        taskKey="WEB-7"
        title="A title that keeps its width"
        selecting
        select={<input type="checkbox" aria-label="Select WEB-7" />}
        menu={<button type="button">Actions</button>}
        people={[{ name: "Ana Ribeiro" }]}
      />
    ))
    const box = screen.getByRole("checkbox", { name: "Select WEB-7" })
    const key = screen.getByText("WEB-7")
    // Same line as the key, before it; not beside the title.
    expect(key.parentElement?.contains(box)).toBe(true)
    expect(box.compareDocumentPosition(key) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Both the menu and the avatar are on the card, the avatar last.
    const menu = screen.getByRole("button", { name: "Actions" })
    const avatar = screen.getByRole("img", { name: "Ana Ribeiro" })
    expect(menu.compareDocumentPosition(avatar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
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
