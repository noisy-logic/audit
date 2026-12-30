import { describe, expect, test } from "bun:test"
import { Node } from "@tiptap/pm/model"
import { EditorState, TextSelection, type Command } from "@tiptap/pm/state"
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
} from "@tiptap/pm/tables"
import { calloutKind } from "../src/extensions.ts"
import { parseFrontMatter, writeFrontMatter } from "../src/frontmatter.ts"
import type { JsonNode } from "../src/json.ts"
import { jsonToMarkdown, markdownToJson } from "../src/markdown.ts"
import { sanitizeRichDoc } from "../src/sanitize.ts"
import { schema } from "../src/schema.ts"
import { jsonToState, stateToJson } from "../src/ydoc.ts"

const ID = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b"
const doc = (...content: JsonNode[]): JsonNode => ({ type: "doc", content })
const para = (...content: JsonNode[]): JsonNode =>
  content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" }
const text = (value: string, ...marks: string[]): JsonNode =>
  marks.length > 0
    ? { type: "text", text: value, marks: marks.map((type) => ({ type })) }
    : { type: "text", text: value }
const link = (value: string, href: string): JsonNode => ({
  type: "text",
  text: value,
  marks: [{ type: "link", attrs: { href } }],
})
const blocks = (markdown: string) => markdownToJson(markdown).content!
const inline = (markdown: string) => blocks(markdown)[0]!.content!
const item = (type: string, value: string, ...rest: JsonNode[]): JsonNode => ({
  type,
  ...(type === "taskItem" ? { attrs: { checked: value === "done" } } : {}),
  content: [para(text(value)), ...rest],
})
const cell = (value: string, colspan = 1): JsonNode => ({
  type: "tableCell",
  attrs: { colspan, rowspan: 1, colwidth: null },
  content: [para(text(value))],
})
const wikilink = (attrs: Record<string, unknown>): JsonNode => ({
  type: "wikilink",
  attrs: { targetType: "doc", targetId: null, anchor: null, alias: null, ...attrs },
})
const withId = (node: JsonNode, id: string): JsonNode => ({ ...node, attrs: { ...node.attrs, id } })

/** Export, import, compare; the stored form is what the sanitiser keeps. */
const roundTrips = (json: JsonNode, mode: "portable" | "lossless" = "lossless") => {
  const markdown = jsonToMarkdown(json, { mode })
  expect(sanitizeRichDoc(markdownToJson(markdown), "doc")).toEqual(sanitizeRichDoc(json, "doc"))
  return markdown
}

describe("links and autolinks", () => {
  test("inline links, angle autolinks and bare URLs become link marks", () => {
    expect(inline("[docs](https://example.test/a) <https://b.test> https://c.test/x.")).toEqual([
      link("docs", "https://example.test/a"),
      text(" "),
      link("https://b.test", "https://b.test"),
      text(" "),
      link("https://c.test/x", "https://c.test/x"),
      text("."),
    ])
  })

  test("export keeps the destination; a link to its own URL is an autolink", () => {
    const json = doc(
      para(link("docs", "/docs/a b"), text(" and "), link("https://x.test", "https://x.test")),
    )
    expect(roundTrips(json, "portable")).toBe("[docs](</docs/a b>) and <https://x.test>\n")
  })

  test("URLs in plain text are escaped so they stay text", () => {
    expect(roundTrips(doc(para(text("see https://x.test"))))).toBe("see https\\://x.test\n")
  })
})

describe("emphasis, strike, underline, highlight, code", () => {
  test("each mark has its syntax", () => {
    const json = doc(
      para(
        text("b", "bold"),
        text(" "),
        text("i", "italic"),
        text(" "),
        text("s", "strike"),
        text(" "),
        text("u", "underline"),
        text(" "),
        text("h", "highlight"),
        text(" "),
        text("c", "code"),
      ),
    )
    expect(roundTrips(json, "portable")).toBe("**b** *i* ~~s~~ <u>u</u> ==h== `c`\n")
  })

  test("overlapping marks nest and round-trip", () => {
    const json = doc(para(text("a", "bold"), text("b", "bold", "italic"), text("c", "italic")))
    roundTrips(json)
  })

  test("_underscores_ import as italic, but not inside words", () => {
    expect(inline("_a_ snake_case_name")).toEqual([text("a", "italic"), text(" snake_case_name")])
  })
})

describe("escaping", () => {
  test("syntax characters in text survive a round trip", () => {
    const literal = "*a* _b_ `c` [d](e) #tag ~~f~~ ==g== $h$ <u>i</u> | ^j ![[k]] &amp; \\ 1. "
    const markdown = roundTrips(doc(para(text(literal))))
    expect(markdown).toContain("\\*a\\*")
    expect(markdown).toContain("\\#tag")
  })

  test("text that starts like a block is escaped at the line start", () => {
    for (const start of ["# h", "> q", "- l", "+ l", "1. o", "2) o", "---", "| a |", "```"]) {
      roundTrips(doc(para(text(start))))
    }
    expect(jsonToMarkdown(doc(para(text("# not a heading"))))).toBe("\\# not a heading\n")
  })

  test("leading and trailing spaces are kept as character references", () => {
    expect(roundTrips(doc(para(text(" a "))))).toBe("&#32;a&#32;\n")
  })
})

describe("lists", () => {
  test("nested bullet, ordered and task lists indent by their marker width", () => {
    const json = doc({
      type: "orderedList",
      attrs: { start: 1 },
      content: [
        item("listItem", "one", {
          type: "bulletList",
          content: [
            item("listItem", "a", { type: "taskList", content: [item("taskItem", "done")] }),
          ],
        }),
        item("listItem", "two"),
      ],
    })
    expect(roundTrips(json, "portable")).toBe("1. one\n   - a\n     - [x] done\n2. two\n")
  })

  test("Obsidian's tab-indented lists nest", () => {
    const list = blocks("- a\n\t- b")[0]!
    expect(list.content![0]!.content![1]!.type).toBe("bulletList")
  })

  test("two adjacent lists of one kind stay two lists", () => {
    const json = doc(
      { type: "bulletList", content: [{ type: "listItem", content: [para(text("a"))] }] },
      { type: "bulletList", content: [{ type: "listItem", content: [para(text("b"))] }] },
    )
    expect(roundTrips(json, "portable")).toBe("- a\n\n* b\n")
  })
})

describe("tables", () => {
  test("GFM tables keep column alignment", () => {
    const table = blocks("| a | b |\n| :-- | --: |\n| 1 | x\\|y |")[0]!
    expect(table.content![0]!.content![1]!.attrs).toEqual({ align: "right" })
    expect(table.content![1]!.content![1]!.content![0]!.content).toEqual([text("x|y")])
    roundTrips(doc(table))
  })

  test("merged cells survive lossless export as JSON before a GFM preview", () => {
    const json = doc({
      type: "table",
      content: [
        { type: "tableRow", content: [cell("wide", 2)] },
        { type: "tableRow", content: [cell("a"), cell("b")] },
      ],
    })
    const markdown = roundTrips(json)
    expect(markdown.startsWith("<!--audit:table:{")).toBe(true)
  })

  test("each change of the editor's table menu survives Markdown and the shared document", () => {
    const start = doc(
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { ...cell("a"), type: "tableHeader" },
              { ...cell("b"), type: "tableHeader" },
            ],
          },
          { type: "tableRow", content: [cell("1"), cell("2")] },
        ],
      },
      para(text("after")),
    )
    const commands: ReadonlyArray<Command> = [
      addRowBefore,
      addRowAfter,
      addColumnBefore,
      addColumnAfter,
      deleteRow,
      deleteColumn,
      deleteTable,
    ]
    for (const command of commands) {
      // In the header row and in a body row: a row put above the header is not one.
      for (const word of ["a", "2"]) {
        const node = Node.fromJSON(schema, start)
        let pos = -1
        node.descendants((child, offset) => {
          if (child.text === word) pos = offset
          return pos === -1
        })
        let state = EditorState.create({ doc: node, selection: TextSelection.create(node, pos) })
        expect(command(state, (tr) => (state = state.apply(tr)))).toBe(true)
        // Without the editor no block id is given: none is written, rather than an empty one.
        const json = JSON.parse(
          JSON.stringify(state.doc.toJSON(), (key, value: unknown) =>
            key === "id" && value === null ? undefined : value,
          ),
        ) as JsonNode
        // Both leave out attributes at their defaults; the schema puts them back.
        const markdown = markdownToJson(jsonToMarkdown(json, { mode: "lossless" }))
        expect(Node.fromJSON(schema, markdown).toJSON()).toEqual(state.doc.toJSON())
        expect(Node.fromJSON(schema, stateToJson(jsonToState(json))).toJSON()).toEqual(
          state.doc.toJSON(),
        )
      }
    }
  })
})

/** A cell whose paragraph has an id, as every cell made in the editor does. */
const idCell = (type: string, value: string, id: string, attrs: Record<string, unknown> = {}) => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null, ...attrs },
  content: [withId(para(text(value)), id)],
})
const row = (...content: JsonNode[]): JsonNode => ({ type: "tableRow", content })
const table = (...content: JsonNode[]): JsonNode => ({
  type: "table",
  attrs: { id: "t1" },
  content,
})
/** Each cell as its paragraph's id (`-` for none) and text. */
const cellTexts = (node: JsonNode) =>
  node.content!.map((r) =>
    r.content!.map(
      (c) => `${c.content![0]!.attrs?.id ?? "-"}:${c.content![0]!.content?.[0]?.text}`,
    ),
  )

describe("tables: an edited preview wins over the JSON before it", () => {
  const stored = table(
    row(
      idCell("tableHeader", "a", "h1", { colwidth: [150] }),
      idCell("tableHeader", "b", "h2", { align: "right" }),
    ),
    row(idCell("tableHeader", "1", "c1"), idCell("tableCell", "2", "c2", { align: "center" })),
    row(idCell("tableHeader", "3", "c3"), idCell("tableCell", "4", "c4")),
  )
  /** The lossless Markdown of `stored`, with `edit` applied to its visible table. */
  const edited = (edit: (preview: string) => string) => {
    const markdown = jsonToMarkdown(doc(stored), { mode: "lossless" })
    const [comment, ...rest] = markdown.split("\n")
    const result = blocks([comment, edit(rest.join("\n"))].join("\n"))[0]!
    return sanitizeRichDoc(doc(result), "doc").content![0]!
  }

  test("an unchanged preview gives the JSON exactly", () => {
    expect(edited((preview) => preview)).toEqual(sanitizeRichDoc(doc(stored), "doc").content![0]!)
  })

  test("an edited cell takes the text and keeps its id, type, width and alignment; the rest stays", () => {
    const result = edited((preview) => preview.replace("| 2 |", "| 29 |").replace("| a |", "| A |"))
    expect(cellTexts(result)).toEqual([
      ["h1:A", "h2:b"],
      ["c1:1", "c2:29"],
      ["c3:3", "c4:4"],
    ])
    expect(result.attrs?.id).toBe("t1")
    expect(result.content![0]!.content![0]!.attrs).toMatchObject({ colwidth: [150] })
    expect(result.content![1]!.content![0]!.type).toBe("tableHeader")
    expect(result.content![1]!.content![1]!.attrs).toMatchObject({ align: "center" })
  })

  test("a new alignment for a column applies to the whole column", () => {
    const result = edited((preview) => preview.replace("| --- | ---: |", "| :---: | ---: |"))
    expect(result.content!.map((r) => r.content![0]!.attrs?.align)).toEqual([
      "center",
      "center",
      "center",
    ])
    expect(result.content!.map((r) => r.content![1]!.attrs?.align)).toEqual([
      "right",
      "center",
      null,
    ])
    expect(cellTexts(result)[2]).toEqual(["c3:3", "c4:4"])
  })

  test("rows added, moved in between and removed: the rows left alone keep their ids", () => {
    const result = edited((preview) =>
      preview.replace("| 1 | 2 |\n", "| new | row |\n| 1 | 2 |\n").replace("| 3 | 4 |", ""),
    )
    expect(cellTexts(result)).toEqual([
      ["h1:a", "h2:b"],
      ["-:new", "-:row"],
      ["c1:1", "c2:2"],
    ])
  })

  test("a new column or merged cells: the text wins whole, with the table's id", () => {
    const wider = edited((preview) =>
      preview
        .replace("| a | b |", "| a | b | c |")
        .replace("| --- | ---: |", "| --- | ---: | --- |"),
    )
    expect(cellTexts(wider)[0]).toEqual(["-:a", "-:b", "-:c"])
    expect(wider.attrs?.id).toBe("t1")

    const merged = table(row({ ...idCell("tableCell", "wide", "w1"), attrs: { colspan: 2 } }))
    const markdown = jsonToMarkdown(doc(merged), { mode: "lossless" }).replace(
      "| wide |",
      "| wider |",
    )
    const result = blocks(markdown)[0]!
    expect(result.attrs?.id).toBe("t1")
    expect(result.content![0]!.content![0]!.content![0]!.content).toEqual([text("wider")])
  })
})

describe("code blocks", () => {
  test("fences carry the language and outgrow backticks inside", () => {
    const json = doc({
      type: "codeBlock",
      attrs: { language: "mermaid" },
      content: [{ type: "text", text: "graph TD\n```\nA-->B" }],
    })
    expect(roundTrips(json)).toBe("````mermaid\ngraph TD\n```\nA-->B\n````\n")
  })
})

describe("callouts", () => {
  test("type, title and folding round-trip; unknown and alias types render as known kinds", () => {
    const json = doc({
      type: "callout",
      attrs: { type: "faq", title: "Why?", foldable: true, folded: true },
      content: [para(text("Because."))],
    })
    expect(roundTrips(json)).toBe("> [!faq]- Why?\n> Because.\n")
    expect(calloutKind("faq")).toBe("question")
    expect(calloutKind("whatever")).toBe("note")
    expect(calloutKind("danger")).toBe("danger")
  })

  test("legacy callouts and their stored attributes stay valid", () => {
    expect(blocks("> [!warning]\n> Careful")[0]!.attrs).toEqual({ type: "warning" })
    const old = doc({ type: "callout", attrs: { type: "info" }, content: [para(text("x"))] })
    expect(sanitizeRichDoc(old, "doc").content![0]!.attrs).toEqual({
      id: null,
      type: "info",
      title: null,
      foldable: false,
      folded: false,
    })
  })
})

describe("footnotes", () => {
  test("references and definitions; definitions gather at the end", () => {
    const parsed = markdownToJson("Text[^1].\n\n[^1]: The note.\n    More.\n\nAfter.")
    expect(parsed.content!.map((node) => node.type)).toEqual([
      "paragraph",
      "paragraph",
      "footnotes",
    ])
    expect(parsed.content![0]!.content![1]).toEqual({ type: "footnoteRef", attrs: { id: "1" } })
    const json = doc(para(text("a"), { type: "footnoteRef", attrs: { id: "n" } }), {
      type: "footnotes",
      content: [
        { type: "footnote", attrs: { id: "n" }, content: [para(text("one")), para(text("two"))] },
      ],
    })
    expect(roundTrips(json)).toBe("a[^n]\n\n[^n]: one\n\n    two\n")
  })
})

describe("math", () => {
  test("inline $…$ and block $$…$$", () => {
    expect(inline("costs $5 and $x^2$ ok")).toEqual([
      text("costs $5 and "),
      { type: "mathInline", attrs: { latex: "x^2" } },
      text(" ok"),
    ])
    const json = doc(para({ type: "mathInline", attrs: { latex: "a_1" } }, text("2")), {
      type: "mathBlock",
      attrs: { latex: "\\int_0^1 x\\,dx" },
    })
    expect(roundTrips(json)).toBe("$a_1$<!---->2\n\n$$\n\\int_0^1 x\\,dx\n$$\n")
  })
})

describe("wikilinks and embeds", () => {
  test("portable forms read as unresolved links of the implied type", () => {
    expect(
      inline("[[Plan#Goals|the plan]] [[ENG-142]] [[@ada]] [[~general]] [[#Intro]] [[#^abc]]"),
    ).toEqual([
      wikilink({ title: "Plan", anchor: "Goals", alias: "the plan" }),
      text(" "),
      // Old task keys name nothing of their own: a note of that name, as in Obsidian.
      wikilink({ title: "ENG-142" }),
      text(" "),
      wikilink({ targetType: "user", title: "ada" }),
      text(" "),
      wikilink({ targetType: "channel", title: "general" }),
      text(" "),
      wikilink({ title: "", anchor: "Intro" }),
      text(" "),
      wikilink({ title: "", anchor: "^abc" }),
    ])
  })

  test("channels are written [[~name]]; titles starting with @ or ~ are escaped", () => {
    const json = doc(
      para(
        wikilink({ targetType: "channel", title: "general" }),
        text(" "),
        wikilink({ title: "~home" }),
        text(" "),
        wikilink({ title: "@me" }),
      ),
    )
    expect(roundTrips(json, "portable")).toBe("[[~general]] [[\\~home]] [[\\@me]]\n")
  })

  test("portable export writes links into the exported doc as same-note links", () => {
    const json = doc(
      para(
        wikilink({ targetId: ID, title: "This doc", anchor: "h-1" }),
        text(" "),
        wikilink({ targetId: ID, title: "This doc", anchor: "^b1" }),
      ),
    )
    expect(
      jsonToMarkdown(json, { docId: ID, resolveAnchor: ({ anchor }) => `Heading ${anchor}` }),
    ).toBe("[[#Heading h-1]] [[#^b1]]\n")
    expect(jsonToMarkdown(json, { docId: ID, mode: "lossless" })).toBe(
      `[[This doc#h-1]]<!--audit:doc:${ID}#h-1--> [[This doc#^b1]]<!--audit:doc:${ID}#%5Eb1-->\n`,
    )
  })

  test("lossless export adds the id and anchor in a comment", () => {
    const json = doc(
      para(wikilink({ targetId: ID, title: "Plan", anchor: "h-1", alias: "the plan" })),
    )
    expect(roundTrips(json)).toBe(`[[Plan#h-1|the plan]]<!--audit:doc:${ID}#h-1-->\n`)
  })

  test("lossless export keeps a link to a component's item, its type and id", () => {
    const json = doc(
      para(
        wikilink({ targetType: "rooms:room", targetId: ID, title: "Atlas" }),
        text(" "),
        wikilink({ targetType: "rooms-report:daily_note", targetId: ID, title: "Monday" }),
      ),
    )
    expect(roundTrips(json)).toBe(
      `[[Atlas]]<!--audit:rooms:room:${ID}--> [[Monday]]<!--audit:rooms-report:daily_note:${ID}-->\n`,
    )
  })

  test("portable export uses the current title and heading text", () => {
    const json = doc(para(wikilink({ targetId: ID, title: "Old", anchor: "h-1" })))
    const markdown = jsonToMarkdown(json, {
      resolveTitle: () => "New title",
      resolveAnchor: () => "Goals",
    })
    expect(markdown).toBe("[[New title#Goals]]\n")
  })

  test("embeds are block lines, files by extension", () => {
    expect(blocks("![[Plan#^abc]]\n\n![[diagram.png]]")).toEqual([
      {
        type: "embed",
        attrs: { targetType: "doc", targetId: null, anchor: "^abc", title: "Plan" },
      },
      {
        type: "embed",
        attrs: { targetType: "file", targetId: null, anchor: null, title: "diagram.png" },
      },
    ])
    roundTrips(
      doc({
        type: "embed",
        attrs: { id: "e1", targetType: "doc", targetId: ID, anchor: null, title: "Plan" },
      }),
    )
  })

  test("a name ending in / is a folder or a project; a title ending so is escaped", () => {
    expect(inline("[[engineering/Guides/]] [[engineering/]] [[Guides\\/]]")).toEqual([
      {
        type: "wikilink",
        attrs: {
          targetType: "folder",
          targetId: null,
          anchor: null,
          title: "engineering/Guides",
          alias: null,
        },
      },
      text(" "),
      {
        type: "wikilink",
        attrs: {
          targetType: "folder",
          targetId: null,
          anchor: null,
          title: "engineering",
          alias: null,
        },
      },
      text(" "),
      {
        type: "wikilink",
        attrs: { targetType: "doc", targetId: null, anchor: null, title: "Guides/", alias: null },
      },
    ])
    const linked = (targetType: string, title: string): JsonNode => ({
      type: "wikilink",
      attrs: { targetType, targetId: ID, anchor: null, title, alias: null },
    })
    expect(roundTrips(doc(para(linked("folder", "Guides"))))).toStartWith("[[Guides/]]<!--")
    expect(roundTrips(doc(para(linked("project", "engineering"))))).toStartWith(
      "[[engineering/]]<!--audit:project:",
    )
    expect(jsonToMarkdown(doc(para(linked("folder", "Guides"))), { mode: "portable" })).toBe(
      "[[Guides/]]\n",
    )
    expect(roundTrips(doc(para(linked("doc", "Either/")))).startsWith("[[Either\\/]]")).toBe(true)
  })

  test("old mention-based links stay valid", () => {
    const old = doc(para({ type: "mention", attrs: { id: ID, type: "doc", label: "Plan" } }))
    expect(sanitizeRichDoc(old, "doc")).toEqual(old as never)
  })
})

describe("tags", () => {
  test("#tags and nested tags; not inside words or all digits", () => {
    expect(inline("#Area/sub-tag C# #123x #1_ x")).toEqual([
      { type: "tag", attrs: { path: "area/sub-tag" } },
      text(" C# "),
      { type: "tag", attrs: { path: "123x" } },
      text(" "),
      { type: "tag", attrs: { path: "1_" } },
      text(" x"),
    ])
    roundTrips(doc(para(text("a"), { type: "tag", attrs: { path: "x" } }, text("b"))))
  })
})

const task = (title: string, targetId: string | null = null): JsonNode =>
  wikilink({ targetType: "task", targetId, title })

describe("task refs", () => {
  test("engineering#34 and #34 in running text are task links, under GitHub's rules", () => {
    expect(inline("engineering#34, (#7) “Ops#2” **eng#8** x")).toEqual([
      task("engineering#34"),
      text(", ("),
      task("#7"),
      text(") “"),
      task("Ops#2"),
      text("” "),
      // Atoms carry no marks: the sanitiser drops them.
      { ...task("eng#8"), marks: [{ type: "bold" }] },
      text(" x"),
    ])
  })

  test("what is not a ref stays text: GitHub's, inside words, followed by a word, code, escaped", () => {
    for (const source of [
      "owner/repo#34",
      "x-y#",
      "a.b#3",
      "engineering#34abc",
      "#034",
      "#1234567890",
      "engineering\\#34",
      "\\#34",
      "C#",
    ]) {
      expect(inline(source)).toEqual([text(source.replaceAll("\\", ""))])
    }
    expect(inline("`#343434` #fff")).toEqual([
      text("#343434", "code"),
      text(" "),
      { type: "tag", attrs: { path: "fff" } },
    ])
  })

  test("[[X#34]] and ![[X#34]] read as a heading until the server finds a project X", () => {
    expect(inline("[[engineering#34|the bug]]")).toEqual([
      wikilink({ title: "engineering", anchor: "34", alias: "the bug" }),
    ])
    expect(blocks("![[engineering#34]]")).toEqual([
      {
        type: "embed",
        attrs: { targetType: "doc", targetId: null, anchor: "34", title: "engineering" },
      },
    ])
    expect(inline("[[engineering/Guides/Onboarding]]")).toEqual([
      wikilink({ title: "engineering/Guides/Onboarding" }),
    ])
  })

  test("a task without its own text is written bare; with it, as a wikilink", () => {
    const json = doc(
      para(
        text("x"),
        task("Fix the login", ID),
        text("9 "),
        { type: "mention", attrs: { id: ID, type: "task", label: "Fix the login" } },
        text(" "),
        wikilink({ targetType: "task", targetId: ID, title: "Fix the login", alias: "it" }),
      ),
    )
    const markdown = jsonToMarkdown(json, { resolveTitle: () => "engineering#34" })
    expect(markdown).toBe("x<!---->engineering#34<!---->9 engineering#34 [[engineering#34|it]]\n")
    expect(inline(markdown)).toEqual([
      text("x"),
      task("engineering#34"),
      text("9 "),
      task("engineering#34"),
      text(" "),
      wikilink({ title: "engineering", anchor: "34", alias: "it" }),
    ])
  })

  test("lossless keeps the id after a bare ref and the written ref while unresolved", () => {
    const json = doc(para(task("Engineering#34", ID), text(" and "), task("#3")))
    expect(roundTrips(json)).toBe(`Engineering#34<!--audit:task:${ID}--> and #3\n`)
    roundTrips(doc(para(wikilink({ targetType: "task", targetId: ID, title: "Fix it" }))))
    roundTrips(
      doc(para(wikilink({ targetType: "task", targetId: ID, title: "ops#2", alias: "that" }))),
    )
  })

  test("text that looks like a ref is escaped", () => {
    expect(roundTrips(doc(para(text("see engineering#34 and #2"))), "portable")).toBe(
      "see engineering\\#34 and \\#2\n",
    )
  })
})

describe("task embeds and mentions", () => {
  test("[task:id] round-trips", () => {
    const json = doc({ type: "taskEmbed", attrs: { taskId: ID } })
    expect(roundTrips(json, "portable")).toBe(`[task:${ID}]\n`)
  })

  test("mentions are @label in portable mode and keep their id in lossless mode", () => {
    const json = doc(para({ type: "mention", attrs: { id: ID, type: "user", label: "Ada" } }))
    expect(jsonToMarkdown(json)).toBe("@Ada\n")
    expect(roundTrips(json)).toBe(`[@Ada](audit:user/${ID})\n`)
  })
})

describe("block ids", () => {
  test("^id ends paragraphs, headings and list items; structured blocks take a line after", () => {
    const json = doc(
      withId({ type: "heading", attrs: { level: 2 }, content: [text("H")] }, "h1"),
      withId(para(text("p")), "p1"),
      {
        type: "bulletList",
        content: [withId({ type: "listItem", content: [withId(para(text("i")), "ip")] }, "li")],
      },
      withId({ type: "blockquote", content: [para(text("q"))] }, "q1"),
    )
    expect(roundTrips(json)).toBe("## H ^h1\n\np ^p1\n\n- i<!--audit:^ip--> ^li\n\n> q\n\n^q1\n")
  })

  test("portable export writes only the ids something links to", () => {
    const json = doc(withId(para(text("a")), "a1"), withId(para(text("b")), "b1"))
    expect(jsonToMarkdown(json, { blockIds: new Set(["b1"]) })).toBe("a\n\nb ^b1\n")
  })
})

describe("front matter", () => {
  test("parse and write the flat YAML subset", () => {
    const data = {
      aliases: ["Plan", "The plan"],
      tags: ["a/b"],
      due: "2026-12-01",
      done: false,
      n: 3,
    }
    const written = writeFrontMatter(data, "# Body\n")
    expect(written).toBe(
      "---\naliases:\n  - Plan\n  - The plan\ntags:\n  - a/b\ndue: 2026-12-01\ndone: false\nn: 3\n---\n# Body\n",
    )
    expect(parseFrontMatter(written)).toEqual({ data, body: "# Body\n" })
    expect(parseFrontMatter("---\ntags: [x, 'y z']\nempty:\n---\nbody")).toEqual({
      data: { tags: ["x", "y z"], empty: null },
      body: "body",
    })
  })

  test("import skips front matter; a leading divider is written so it is not mistaken for it", () => {
    expect(blocks("---\ntitle: x\n---\n# Hi")).toEqual([
      { type: "heading", attrs: { level: 1 }, content: [text("Hi")] },
    ])
    const json = doc({ type: "horizontalRule" }, para(text("a: b")), { type: "horizontalRule" })
    expect(roundTrips(json)).toBe("***\n\na: b\n\n---\n")
  })
})

describe("hard breaks and empty paragraphs", () => {
  test("a hard break is a backslash line end, or <br> at the end", () => {
    const json = doc(para(text("a"), { type: "hardBreak" }, text(" b"), { type: "hardBreak" }))
    expect(roundTrips(json)).toBe("a\\\n&#32;b<br>\n")
  })

  test("empty paragraphs between blocks are <p></p>", () => {
    expect(roundTrips(doc(para(text("a")), para(), para(text("b"))))).toBe("a\n\n<p></p>\n\nb\n")
  })
})
