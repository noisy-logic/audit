import "../../../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { useState } from "react"
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { EntityRef } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { library } from "@audit/genui/library"
import { serveApi } from "@audit/web-core/test/api"
import { renderWithProviders } from "../../../../test/render.tsx"
import { docKeys } from "@audit/web-core/docs/queries"

// Dynamic: the Lingui macro mock in test/dom.ts must be installed before the import graph loads.
const { AnswerText } = await import("./answer.tsx")
const { GeneratedActionsContext } = await import("./actions.ts")
const { answerLibrary } = await import("./library.tsx")
// Loaded up front so the lazy block renders without a Suspense round trip in each test.
await import("./block.tsx")

const DOC_ID = "00000000-0000-4000-8000-0000000000d1" as EntityId
const TASK_ID = "00000000-0000-4000-8000-0000000000a1" as EntityId

const PROGRAM = [
  "root = Stack([table, chart, next])",
  `table = Table(["Doc", "Open"], [["[[Roadmap]]<!--audit:doc:${DOC_ID}-->", 3], ["Plain <b>bold</b> ![x](https://evil.example/x.png)", 1]])`,
  'chart = BarChart("Open items", ["Roadmap", "Other"], [Series("Open", [3, 1])])',
  'next = Buttons([Button("Show the goals", @ToAssistant("What are the roadmap goals?"))])',
].join("\n")

const ANSWER = `Here is where things stand.\n\n\`\`\`openui-lang\n${PROGRAM}\n\`\`\`\n\nAsk for more.`

const seed = (queryClient: {
  setQueryData: (key: ReadonlyArray<unknown>, value: unknown) => unknown
}) => {
  const doc: EntityRef = {
    id: DOC_ID,
    type: "doc",
    title: "Roadmap",
    restricted: false,
    deleted: false,
  }
  queryClient.setQueryData(docKeys.entity(DOC_ID), doc)
  const task: EntityRef = { id: TASK_ID, type: "task", title: "", restricted: true, deleted: false }
  queryClient.setQueryData(docKeys.entity(TASK_ID), task)
}

const renderAnswer = (
  text: string,
  options: { generative?: boolean; streaming?: boolean; ask?: (message: string) => void } = {},
) =>
  renderWithProviders(
    <GeneratedActionsContext.Provider
      value={{ ask: options.ask ?? (() => undefined), canAsk: true }}
    >
      <AnswerText
        text={text}
        generative={options.generative ?? true}
        streaming={options.streaming ?? false}
      />
    </GeneratedActionsContext.Provider>,
    { seed },
  )

beforeEach(() => serveApi(() => undefined))
afterEach(cleanup)

describe("the shared definition", () => {
  test("the browser's library describes exactly what the server prompts with", () => {
    expect(answerLibrary.toSpec()).toEqual(library.toSpec())
    expect(answerLibrary.toJSONSchema()).toEqual(library.toJSONSchema())
    expect(Object.keys(answerLibrary.components).toSorted()).toEqual(
      Object.keys(library.components).toSorted(),
    )
    for (const component of Object.values(answerLibrary.components)) {
      expect(typeof component.component).toBe("function")
    }
  })
})

describe("a generated answer", () => {
  test("renders its table with live links, its chart with an accessible name, and its button", async () => {
    const ask = mock((_message: string) => undefined)
    const view = await renderAnswer(ANSWER, { ask })
    const block = await view.findByRole("region", { name: "Generated content" })
    // The cell's wikilink is the app's own live chip, named by the doc's live title.
    await waitFor(() =>
      expect(block.querySelector("a[data-link-chip]")?.textContent).toBe("Roadmap"),
    )
    // HTML and remote images in model text stay text.
    expect(block.querySelector("b")).toBeNull()
    expect(block.querySelector("img")).toBeNull()
    expect(block.textContent).toContain("<b>bold</b>")
    // The chart is a named image, with its numbers in a table behind a disclosure.
    const chart = view.getByRole("img", { name: /^Open items/ })
    expect(chart.getAttribute("aria-label")).toContain("Roadmap 3")
    expect(view.getByText("Show the data")).toBeTruthy()
    // The button sends its question as the person's message, only when clicked.
    expect(ask).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Show the goals" }))
    })
    expect(ask).toHaveBeenCalledWith("What are the roadmap goals?")
    // The prose around the block is plain Markdown.
    expect(view.getByText("Here is where things stand.")).toBeTruthy()
  })

  test("with generated answers off, the block reads as its text version", async () => {
    const view = await renderAnswer(ANSWER, { generative: false })
    await waitFor(() => expect(view.container.textContent).toContain("Open items"))
    expect(view.queryByRole("region", { name: "Generated content" })).toBeNull()
    expect(view.queryByRole("button", { name: "Show the goals" })).toBeNull()
    expect(view.container.querySelector("table")).not.toBeNull()
    await waitFor(() =>
      expect(view.container.querySelector("a[data-link-chip]")?.textContent).toBe("Roadmap"),
    )
  })

  test("an unknown component or a hostile program shows the text version with a note", async () => {
    const view = await renderAnswer(
      '```openui-lang\nroot = Stack([Marquee("Breaking"), Buttons([Button("Go", @Run(wipe))])])\nwipe = Mutation("delete_all", {})\n```',
    )
    await waitFor(() =>
      expect(view.getByText("Part of this answer is shown as text.")).toBeTruthy(),
    )
    expect(view.container.textContent).toContain("Breaking")
    expect(view.queryByRole("button", { name: "Go" })).toBeNull()
  })

  test("javascript: and data: links never become links; https links show their host", async () => {
    const view = await renderAnswer(
      [
        "```openui-lang",
        "root = Stack([Buttons([a, b, c])])",
        'a = Button("Open", @OpenUrl("javascript:alert(1)"))',
        'b = Button("Data", @OpenUrl("data:text/html,hi"))',
        'c = Button("Spec", @OpenUrl("https://example.com/spec"))',
        "```",
      ].join("\n"),
    )
    const spec = await view.findByRole("link", { name: /Spec/ })
    expect(spec.getAttribute("href")).toBe("https://example.com/spec")
    expect(spec.getAttribute("rel")).toBe("noopener noreferrer")
    expect(spec.textContent).toContain("example.com")
    for (const anchor of view.container.querySelectorAll("a")) {
      expect(anchor.getAttribute("href") ?? "").not.toMatch(/^(javascript|data):/i)
    }
    expect((view.getByRole("button", { name: "Open" }) as HTMLButtonElement).disabled).toBe(true)
    expect((view.getByRole("button", { name: "Data" }) as HTMLButtonElement).disabled).toBe(true)
  })

  test("a reference to an item the reader cannot see shows as restricted", async () => {
    const view = await renderAnswer(
      `\`\`\`openui-lang\nroot = Stack([Reference("task", "${TASK_ID}", "Secret launch plan")])\n\`\`\``,
    )
    await waitFor(() => expect(view.container.textContent).toContain("Restricted item"))
    expect(view.container.textContent).not.toContain("Secret launch plan")
  })

  test("a form sends its question with the answers, as one visible message", async () => {
    const ask = mock((_message: string) => undefined)
    const view = await renderAnswer(
      [
        "```openui-lang",
        'root = Stack([Form("plan", [TextField("goal", "Goal"), Checkbox("urgent", "Urgent")], [Button("Plan it", @ToAssistant("Plan the sprint"))])])',
        "```",
      ].join("\n"),
      { ask },
    )
    const user = userEvent.setup()
    await user.type(await view.findByLabelText("Goal"), "Ship the beta")
    await user.click(view.getByRole("button", { name: "Plan it" }))
    expect(ask).toHaveBeenCalledWith("Plan the sprint\n\n- Goal: Ship the beta")
  })

  test("streamed in small chunks, blocks grow in place and keep focus", async () => {
    let push: (next: { readonly text: string; readonly streaming: boolean }) => void = () =>
      undefined
    function Streaming() {
      const [state, setState] = useState({ text: "", streaming: true })
      push = setState
      return <AnswerText text={state.text} generative streaming={state.streaming} />
    }
    const view = await renderWithProviders(<Streaming />, { seed })
    let focused: HTMLElement | null = null
    for (let end = 4; end <= ANSWER.length; end += 4) {
      await act(async () => push({ text: ANSWER.slice(0, end), streaming: true }))
      // Prose never shows a half-written fence.
      expect(view.container.textContent).not.toContain("```")
      const caption = view.container.querySelector("figcaption")
      if (focused === null && caption !== null) {
        caption.setAttribute("tabindex", "-1")
        caption.focus()
        focused = caption
      }
    }
    await act(async () => push({ text: ANSWER, streaming: false }))
    expect(focused).not.toBeNull()
    expect(document.activeElement).toBe(focused)
    await waitFor(() => expect(view.getByRole("button", { name: "Show the goals" })).toBeTruthy())
  })

  test("a turn stopped mid-block keeps what is valid", async () => {
    const stopped = ANSWER.slice(0, ANSWER.indexOf("next = "))
    const view = await renderAnswer(stopped)
    await waitFor(() => expect(view.getByRole("img", { name: /^Open items/ })).toBeTruthy())
    expect(view.container.querySelector("table")).not.toBeNull()
  })
})
