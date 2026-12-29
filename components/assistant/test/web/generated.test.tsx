import "../../../../packages/web-core/test/dom.ts"
import { beforeAll, describe, expect, test } from "bun:test"
import { mountSlot } from "@audit/component-sdk/testing/web"
import { solid } from "@audit/component-sdk/web/solid"
import { MAX_PROGRAM_CHARS, MAX_TABLE_ROWS } from "@audit/genui/limits"
import { GeneratedBlock } from "../../src/web/generated.tsx"
import { loadWords } from "../../src/web/words.ts"

beforeAll(() => loadWords("en"))

const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Bun.sleep(0)
}

/** Draws `program` as a block; what its buttons send is in `asked`. */
const draw = async (program: string, asText = false) => {
  const asked: Array<string> = []
  const slot = solid((props: { program: string }) => (
    <GeneratedBlock
      program={props.program}
      asText={asText}
      actions={{ ask: (message) => asked.push(message) }}
    />
  ))
  const mounted = await mountSlot(slot, { program })
  await settle()
  return { ...mounted, asked }
}

// A named section is a region.
const region = (element: HTMLElement) => element.querySelector("section[aria-label]")

describe("generated blocks", () => {
  test("a table, a chart with its description and data table, and figures are drawn in a region", async () => {
    const { element, unmount } = await draw(
      [
        "root = Stack([figures, table, chart])",
        'figures = Figures([Figure("Open", 14), Figure("Overdue", 2, "since Monday", "negative")])',
        'table = Table(["Column", "Tasks"], [["To do", 3], ["Review", 7]])',
        'chart = BarChart("Open tasks by column", ["To do", "Review"], [Series("Tasks", [3, 7])])',
      ].join("\n"),
    )
    expect(region(element)?.getAttribute("aria-label")).toBe("Generated content")
    expect(element.querySelectorAll("table").length).toBe(2)
    const chart = element.querySelector('svg[role="img"]')
    expect(chart?.getAttribute("aria-label")).toStartWith("Open tasks by column.")
    expect(chart?.getAttribute("aria-label")).toContain("highest at Review")
    expect(element.querySelector("details summary")?.textContent).toBe("Show the data")
    expect(element.textContent).toContain("since Monday")
    unmount()
  })

  test("never an image: Markdown inside a block shows one as text", async () => {
    const { element, unmount } = await draw(
      'root = Stack([Text("Look ![chart](https://tracker.example/pixel.png)")])',
    )
    expect(element.querySelector("img")).toBeNull()
    expect(element.textContent).toContain("\\![chart]")
    unmount()
  })

  test("a button sends its message as the person's own, only on click, and shows it first", async () => {
    const { element, asked, unmount } = await draw(
      'root = Stack([Buttons([Button("Overdue?", @ToAssistant("Which tasks are overdue?"))])])',
    )
    const button = element.querySelector("button")!
    expect(asked).toEqual([])
    expect(button.getAttribute("title")).toBe("Sends as your message: Which tasks are overdue?")
    button.click()
    expect(asked).toEqual(["Which tasks are overdue?"])
    unmount()
  })

  test("a form adds its answers to the message its button sends", async () => {
    const { element, asked, unmount } = await draw(
      'root = Stack([Form("plan", [TextField("goal", "Goal")], [Button("Plan it", @ToAssistant("Plan the week"))])])',
    )
    const input = element.querySelector("input")!
    input.value = "Ship search"
    input.dispatchEvent(new Event("input", { bubbles: true }))
    element.querySelector("form button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    expect(asked).toEqual(["Plan the week\n\n- Goal: Ship search"])
    unmount()
  })

  test("a link to another site opens in a new tab and shows where it goes", async () => {
    const { element, unmount } = await draw(
      'root = Stack([Buttons([Button("Docs", @OpenUrl("https://docs.example.com/guide"))])])',
    )
    const link = element.querySelector("a")!
    expect(link.getAttribute("href")).toBe("https://docs.example.com/guide")
    expect(link.getAttribute("target")).toBe("_blank")
    expect(link.getAttribute("rel")).toBe("noopener noreferrer")
    expect(link.textContent).toContain("(docs.example.com)")
    unmount()
  })

  test("a refused link or a fourth kind of action shows the whole block as its text version", async () => {
    for (const program of [
      'root = Stack([Buttons([Button("Run", @OpenUrl("javascript:alert(1)"))])])',
      'root = Stack([Buttons([Button("Run", @Run(query))])])\nquery = Query("tasks")',
    ]) {
      const { element, unmount } = await draw(program)
      expect(region(element)).toBeNull()
      expect(element.querySelector("a, button")).toBeNull()
      unmount()
    }
  })

  test("a reference goes through the reader as a live link, checked with the reader's rights", async () => {
    const { element, unmount } = await draw(
      'root = Stack([Reference("task", "0193b0d8-1111-7000-8000-000000000001", "Fix login")])',
    )
    // The test's reader shows the Markdown it gets: the same wikilink the assistant writes.
    expect(element.textContent).toContain("[[")
    expect(element.textContent).toContain("Fix login")
    unmount()
  })

  test("limits: a table is cut at its rows, a program past its size is text", async () => {
    const rows = Array.from(
      { length: MAX_TABLE_ROWS + 50 },
      (_, index) => `["row ${index}", ${index}]`,
    )
    const table = await draw(`root = Stack([Table(["Name", "N"], [${rows.join(", ")}])])`)
    expect(table.element.querySelectorAll("tbody tr").length).toBe(MAX_TABLE_ROWS)
    table.unmount()

    const huge = `root = Stack([Text("${"x".repeat(MAX_PROGRAM_CHARS)}")])`
    const large = await draw(huge)
    expect(region(large.element)).toBeNull()
    large.unmount()
  })

  test("off for the reader, a block reads as its text version with the same information", async () => {
    const { element, unmount } = await draw(
      'root = Stack([Table(["Column", "Tasks"], [["Review", 7]])])',
      true,
    )
    expect(region(element)).toBeNull()
    expect(element.textContent).toContain("| Review | 7 |")
    unmount()
  })
})
