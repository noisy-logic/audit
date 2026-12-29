import { describe, expect, test } from "bun:test"
import { COMPONENT_NAMES } from "../src/library.ts"
import { MAX_PROGRAM_CHARS, MAX_TEXT_CHARS } from "../src/limits.ts"
import { inspectProgram } from "../src/program.ts"
import { hasGeneratedBlocks } from "../src/segments.ts"
import { replaceStringLiterals, stringLiterals } from "../src/strings.ts"
import { programToMarkdown, textVersion } from "../src/text.ts"

const TASK_ID = "0193b0d8-1111-7000-8000-000000000001"

const text = (...lines: ReadonlyArray<string>) => programToMarkdown(lines.join("\n"))

/** An answer holding `program` as its block. */
const answer = (program: string) => `Intro\n\n\`\`\`openui-lang\n${program}\n\`\`\``

/** A program whose one string holds `program` as a block of its own. */
const nested = (program: string) =>
  `root = Stack([Text(${JSON.stringify(`\`\`\`openui-lang\n${program}\n\`\`\``)})])`

describe("the text version of each component", () => {
  test("Text, Heading and List keep their Markdown, links and citations included", () => {
    expect(
      text(
        'root = Stack([Heading("Plan", "2"), Text("See [[Roadmap#Goals]]<!--audit:doc:#goals-->."), List(["**one**", "two\\nlines"]), List(["a", "b"], true)])',
      ),
    ).toBe(
      [
        "## Plan",
        "See [[Roadmap#Goals]]<!--audit:doc:#goals-->.",
        "- **one**\n- two\n  lines",
        "1. a\n2. b",
      ].join("\n\n"),
    )
  })

  test("Table: one line per row, pipes escaped, numbers kept, caption after", () => {
    expect(
      text(
        'root = Stack([Table(["Task", "Points"], [["[[engineering#1]] a | b", 3], ["two\\nlines", 1.5]], "From [[Sprint]]")])',
      ),
    ).toBe(
      [
        "| Task | Points |\n| --- | --- |\n| [[engineering#1]] a \\| b | 3 |\n| two lines | 1.5 |",
        "From [[Sprint]]",
      ].join("\n\n"),
    )
  })

  test("Figures, Badges and Progress", () => {
    expect(
      text(
        'root = Stack([Figures([Figure("Open", 14), Figure("Late", "2", "since Monday", "negative")]), Badges([Badge("On track", "positive"), Badge("Review")]), Progress("Done", 3, 12)])',
      ),
    ).toBe(
      [
        "- **Open:** 14\n- **Late:** 2 (since Monday)",
        "On track · Review",
        "Done: 3 / 12 (25%)",
      ].join("\n\n"),
    )
  })

  test("charts become a titled table with their caption", () => {
    expect(
      text(
        "root = Stack([bar, line, share])",
        'bar = BarChart("Tasks", ["To do", "Done"], [Series("Open", [3, 4]), Series("Bugs", [1, 0.25])], "tasks", "Per [[Board]]")',
        'line = LineChart("Burn", ["Mon", "Tue"], [Series("Left", [9, 5])])',
        'share = ShareChart("Time", ["Dev", "QA"], [30, 10], "h")',
      ),
    ).toBe(
      [
        "**Tasks**",
        "|  | Open (tasks) | Bugs (tasks) |\n| --- | --- | --- |\n| To do | 3 | 1 |\n| Done | 4 | 0.25 |",
        "Per [[Board]]",
        "**Burn**",
        "|  | Left |\n| --- | --- |\n| Mon | 9 |\n| Tue | 5 |",
        "**Time**",
        "|  |  | % |\n| --- | --- | --- |\n| Dev | 30 h | 75% |\n| QA | 10 h | 25% |",
      ].join("\n\n"),
    )
  })

  test("Tabs, Section and Callout", () => {
    expect(
      text(
        'root = Stack([Tabs([Tab("One", [Text("first")]), Tab("Two", [Text("second")])]), Section("More", [Text("inside")]), Callout("Mind\\nthis", "warning", "Careful")])',
      ),
    ).toBe(
      [
        "**One**",
        "first",
        "**Two**",
        "second",
        "**More**",
        "inside",
        "> [!warning] Careful\n> Mind\n> this",
      ].join("\n\n"),
    )
  })

  test("Buttons: links and copied text are kept, questions to the assistant are not", () => {
    expect(
      text(
        'root = Stack([Buttons([Button("More", @ToAssistant("Tell me more")), Button("Spec", @OpenUrl("https://example.com/spec")), Button("Board", @OpenUrl("/p/engineering/board")), Button("Command", @Copy("bun test"))])])',
      ),
    ).toBe(
      "- [Spec](https://example.com/spec) (example.com)\n- [Board](/p/engineering/board)\n- Command: `bun test`",
    )
  })

  test("Form: its questions and choices", () => {
    expect(
      text(
        'root = Stack([Form("plan", [TextField("goal", "Goal"), SelectField("size", "Size", ["S", "M"]), Checkbox("urgent", "Urgent")], [Button("Plan", @ToAssistant("Plan it"))])])',
      ),
    ).toBe("- Goal\n- Size: S / M\n- Urgent")
  })

  test("Reference: the lossless wikilink the assistant writes, mentions for people", () => {
    expect(
      text(
        `root = Stack([Reference("task", "${TASK_ID}", "engineering#1 Fix [it]"), Reference("person", "${TASK_ID}", "Ana"), Reference("doc", "not-an-id", "Plan")])`,
      ),
    ).toBe(
      [
        `[[engineering\\#1 Fix \\[it\\]]]<!--audit:task:${TASK_ID}-->`,
        `[[@Ana]]<!--audit:user:${TASK_ID}-->`,
        "[[Plan]]<!--audit:doc:-->",
      ].join("\n\n"),
    )
  })

  test("every component in the library has a text version", () => {
    const covered = new Set<string>()
    const sample = [
      'root = Stack([Text("t"), Heading("h"), List(["l"]), Table(["c"], [["r"]]), Figures([Figure("f", 1)]), BarChart("b", ["x"], [Series("s", [1])]), LineChart("l", ["x"], [Series("s", [1])]), ShareChart("p", ["x"], [1]), Tabs([Tab("tab", [Text("in tab")])]), Section("sec", [Text("in sec")]), Callout("c"), Badges([Badge("badge")]), Progress("p", 1), Buttons([Button("b", @Copy("x"))]), Form("f", [TextField("n", "field"), SelectField("s", "select", ["o"]), Checkbox("c", "check")], []), Reference("doc", "1", "ref")])',
    ].join("\n")
    for (const name of COMPONENT_NAMES) if (sample.includes(`${name}(`)) covered.add(name)
    expect([...covered].toSorted()).toEqual([...COMPONENT_NAMES].toSorted())
    expect(inspectProgram(sample)).toEqual([])
    const markdown = programToMarkdown(sample)
    for (const shown of [
      "t",
      "## h",
      "- l",
      "| c |",
      "**f:** 1",
      "**b**",
      "**p**",
      "**tab**",
      "in tab",
      "**sec**",
      "in sec",
      "> [!note]",
      "badge",
      "p: 1 / 100",
      "- b: `x`",
      "- field",
      "select: o",
      "- check",
      "[[ref]]",
    ]) {
      expect(markdown).toContain(shown)
    }
  })
})

describe("programs that do not render still read", () => {
  test("an unknown component is refused and its text is kept", () => {
    const program = 'root = Stack([Marquee("Breaking", ["news"]), Text("rest")])'
    expect(inspectProgram(program)).toContain("unknown-component")
    expect(programToMarkdown(program)).toBe("Breaking\n\nnews\n\nrest")
  })

  test("a program with a wrong prop type or no root is refused", () => {
    expect(inspectProgram('root = Stack([Table("not columns", 3)])')).toContain("invalid")
    expect(inspectProgram('title = Text("no stack")')).toContain("no-root")
    expect(programToMarkdown('title = Text("no stack")')).toBe("no stack")
  })

  test("a truncated program keeps what arrived", () => {
    const whole = 'root = Stack([a, b])\na = Text("first")\nb = Table(["x"], [["one"], ["tw'
    const kept = "first\n\n| x |\n| --- |\n| one |\n| tw |"
    expect(programToMarkdown(whole)).toBe(kept)
    expect(textVersion(`Intro\n\n\`\`\`openui-lang\n${whole}`)).toBe(`Intro\n\n${kept}`)
  })

  test("an oversized program is refused and its text version is capped", () => {
    const rows = Array.from({ length: 4000 }, (_, index) => `["row ${index} ${"x".repeat(20)}"]`)
    const program = `root = Stack([Table(["c"], [${rows.join(", ")}])])`
    expect(program.length).toBeGreaterThan(MAX_PROGRAM_CHARS)
    expect(inspectProgram(program)).toEqual(["too-large"])
    expect(programToMarkdown(program).length).toBeLessThanOrEqual(MAX_TEXT_CHARS + 3)
  })

  test("deep nesting and reference cycles are refused without blowing the stack", () => {
    const deep = `root = Stack([${"[".repeat(500)}${"]".repeat(500)}])`
    expect(inspectProgram(deep)).toContain("too-deep")
    expect(programToMarkdown(deep)).toBe("")
    const cycle = 'root = Stack([a])\na = Section("loop", [b])\nb = Stack([root, Text("x")])'
    expect(inspectProgram(cycle)).toContain("cycle")
    expect(programToMarkdown(cycle)).toBe("**loop**\n\nx")
  })

  test("a fan-out of references is bounded", () => {
    const lines = ["root = Stack([s0, s0, s0, s0])"]
    for (let index = 0; index < 30; index++)
      lines.push(`s${index} = Section("s", [s${index + 1}, s${index + 1}])`)
    lines.push('s30 = Text("leaf")')
    const program = lines.join("\n")
    expect(inspectProgram(program)).toContain("too-deep")
    expect(programToMarkdown(program).length).toBeLessThanOrEqual(MAX_TEXT_CHARS + 3)
  })
})

describe("hostile programs", () => {
  test("only https, http and workspace links survive, in buttons and in the text version", () => {
    const program = [
      "root = Stack([Buttons([a, b, c, d, e, f])])",
      'a = Button("Click", @OpenUrl("javascript:alert(document.cookie)"))',
      'b = Button("Data", @OpenUrl("data:text/html,<script>alert(1)</script>"))',
      'c = Button("Proto", @OpenUrl("//evil.example/steal"))',
      'd = Button("Slash", @OpenUrl("/\\\\evil.example"))',
      'e = Button("Login", @OpenUrl("https://user:pass@evil.example/"))',
      'f = Button("Fine", @OpenUrl("https://example.com/ok"))',
    ].join("\n")
    expect(inspectProgram(program)).toEqual([])
    expect(programToMarkdown(program)).toBe("- [Fine](https://example.com/ok) (example.com)")
  })

  test("injected data actions, variables and queries are refused", () => {
    expect(
      inspectProgram(
        'root = Stack([Buttons([Button("Go", @Run(save))])])\nsave = Mutation("delete_all", {})',
      ),
    ).toEqual(expect.arrayContaining(["action", "data"]))
    expect(inspectProgram('$n = 1\nroot = Stack([Buttons([Button("Go", @Set($n, 2))])])')).toEqual(
      expect.arrayContaining(["action", "data"]),
    )
    expect(inspectProgram('root = Stack([Text(@Exfiltrate("x"))])')).not.toEqual([])
    expect(inspectProgram('root = Stack([Text("a" + secret)])\nsecret = Text("b")')).toContain(
      "expression",
    )
  })

  test("stored-message markers are refused, even mid-stream", () => {
    const smuggled =
      'root = Stack([Text("x")])\n]]>openui:scripts?name=x\nfetch("https://evil.example")'
    expect(inspectProgram(smuggled, { streaming: true })).toContain("marker")
  })

  test("while streaming, only problems the rest of the stream cannot fix count", () => {
    expect(inspectProgram("root = Stack([Tex", { streaming: true })).toEqual([])
    expect(
      inspectProgram('root = Stack([Buttons([Button("x", @Run(q', { streaming: true }),
    ).toContain("action")
  })

  test("HTML and remote images stay text", () => {
    const program =
      'root = Stack([Text("<img src=\\"https://evil.example/x.png\\" onerror=\\"alert(1)\\"> ![x](https://evil.example/y.png)"), Image("https://evil.example/z.png")])'
    expect(inspectProgram(program)).toContain("unknown-component")
    // The text version is Markdown text; renderers treat both as text (see the web tests).
    expect(programToMarkdown(program)).toContain("<img src=")
  })

  test("string literals are rewritten without touching the rest of the program", () => {
    const program = 'root = Stack([Text("see [[Plan]] \\"now\\""), Reference("doc", "id", "Plan")])'
    expect(stringLiterals(program)).toEqual(['see [[Plan]] "now"', "doc", "id", "Plan"])
    const rewritten = replaceStringLiterals(program, (value) =>
      value.includes("[[") ? value.replace("[[Plan]]", "[[Plan]]<!--audit:doc:42-->") : undefined,
    )
    expect(rewritten).toBe(
      'root = Stack([Text("see [[Plan]]<!--audit:doc:42--> \\"now\\""), Reference("doc", "id", "Plan")])',
    )
    expect(inspectProgram(rewritten)).toEqual([])
  })

  test("single-quoted literals are read and rewritten as the lexer reads them", () => {
    const program = `root = Stack([Text('it\\'s [[Plan]] "now"'), Text("a 'b' c")])`
    expect(stringLiterals(program)).toEqual([`it's [[Plan]] "now"`, "a 'b' c"])
    const rewritten = replaceStringLiterals(program, (value) =>
      value.includes("[[") ? value.replace("[[Plan]]", "[[Plan]]<!--audit:doc:42-->") : undefined,
    )
    expect(rewritten).toBe(
      `root = Stack([Text("it's [[Plan]]<!--audit:doc:42--> \\"now\\""), Text("a 'b' c")])`,
    )
    expect(programToMarkdown(rewritten)).toBe(`it's [[Plan]]<!--audit:doc:42--> "now"\n\na 'b' c`)
  })

  test("a block inside a program's string does not survive the text version", () => {
    const inner = 'root = Stack([Text("inner")])'
    expect(textVersion(answer(nested(inner)))).toBe("Intro\n\ninner")
    // However deep the nesting goes, no block is left.
    let program = inner
    for (let level = 0; level < 20; level++) program = nested(program)
    const plain = textVersion(answer(program))
    expect(hasGeneratedBlocks(plain)).toBe(false)
  })
})
