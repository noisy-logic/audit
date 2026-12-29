/**
 * The text version of a generated block: readable Markdown carrying the same information. It is
 * what people see when generated answers are off for them or a program cannot render, and what
 * every non-rendering consumer uses: copying, inserting into a doc, history sent to a model,
 * exports. Wikilinks, mentions and citations in the program's Markdown strings are kept as they
 * are, and a `Reference` becomes the same lossless wikilink the assistant writes in prose, so
 * inserting an answer still records its references and backlinks.
 *
 * It is computed from the raw statements, not from the validated tree, so an invalid program or
 * one with unknown components still yields its text.
 */
import type { ASTNode } from "@openuidev/lang-core"
import { REFERENCE_KINDS } from "./names.ts"
import { linkHost, safeLink } from "./links.ts"
import { MAX_DEPTH, MAX_ELEMENTS, MAX_TEXT_CHARS } from "./limits.ts"
import { entryOf, isActionCall, readStatements } from "./program.ts"
import { propOrder } from "./schema.ts"
import { hasGeneratedBlocks, splitAnswer } from "./segments.ts"

/** A program's value, evaluated from its statements: what a renderer draws. */
export type Value =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<Value>
  | {
      readonly kind: "element"
      readonly name: string
      readonly props: Readonly<Record<string, Value>>
      readonly args: ReadonlyArray<Value>
    }
  | { readonly kind: "action"; readonly name: string; readonly args: ReadonlyArray<Value> }
  | { readonly kind: "object"; readonly entries: ReadonlyArray<readonly [string, Value]> }

export type Element = Extract<Value, { kind: "element" }>
export type Action = Extract<Value, { kind: "action" }>
type ObjectValue = Extract<Value, { kind: "object" }>

const isObject = (value: Value | undefined): value is ObjectValue =>
  typeof value === "object" && value !== null && "kind" in value && value.kind === "object"

const isElement = (value: Value | undefined): value is Element =>
  typeof value === "object" && value !== null && "kind" in value && value.kind === "element"

const isAction = (value: Value | undefined): value is Action =>
  typeof value === "object" && value !== null && "kind" in value && value.kind === "action"

/** Every string literal under an expression node, for the kinds the text version does not model. */
const stringsUnder = (node: unknown, out: Array<string>, budget: { left: number }) => {
  if (budget.left <= 0 || typeof node !== "object" || node === null) return
  budget.left -= 1
  if ("k" in node && node.k === "Str" && "v" in node && typeof node.v === "string") {
    out.push(node.v)
    return
  }
  for (const child of Object.values(node)) stringsUnder(child, out, budget)
}

/** Evaluates statements into plain values, following references once per path and within bounds. */
const evaluator = (statements: ReadonlyMap<string, ASTNode>) => {
  let elements = 0
  const evaluate = (node: ASTNode, depth: number, path: ReadonlySet<string>): Value => {
    if (depth > MAX_DEPTH || elements > MAX_ELEMENTS) return null
    switch (node.k) {
      case "Str":
      case "Num":
      case "Bool":
        return node.v
      case "Null":
        return null
      case "Arr":
        return node.els.map((element) => evaluate(element, depth + 1, path))
      case "Obj":
        return {
          kind: "object",
          entries: node.entries.map(
            ([key, value]) => [key, evaluate(value, depth + 1, path)] as const,
          ),
        }
      case "Ref": {
        const target = statements.get(node.n)
        if (target === undefined || path.has(node.n)) return null
        return evaluate(target, depth + 1, new Set([...path, node.n]))
      }
      case "Comp": {
        const args = node.args.map((arg) => evaluate(arg, depth + 1, path))
        if (isActionCall(node)) return { kind: "action", name: node.name, args }
        elements += 1
        const names = propOrder(node.name) ?? []
        const props: Record<string, Value> = {}
        names.forEach((name, index) => {
          if (index < args.length) props[name] = args[index] ?? null
        })
        return { kind: "element", name: node.name, props, args }
      }
      default: {
        const found: Array<string> = []
        stringsUnder(node, found, { left: 200 })
        return found.length === 0 ? null : found.join(" ")
      }
    }
  }
  return evaluate
}

const str = (value: Value | undefined): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : ""

const list = (value: Value | undefined): ReadonlyArray<Value> => (Array.isArray(value) ? value : [])

const oneLine = (text: string) => text.replaceAll(/\s*\n\s*/g, " ").trim()

/** A table cell: one line, pipes escaped. */
const cell = (value: Value | undefined) => oneLine(str(value)).replaceAll("|", "\\|")

const table = (header: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>) => {
  if (header.length === 0) return ""
  const line = (cells: ReadonlyArray<string>) =>
    `| ${header.map((_, index) => cells[index] ?? "").join(" | ")} |`
  return [line(header), `| ${header.map(() => "---").join(" | ")} |`, ...rows.map(line)].join("\n")
}

const number = (value: number) =>
  Number.isFinite(value)
    ? Number.isInteger(value)
      ? String(value)
      : value.toFixed(2).replace(/\.?0+$/, "")
    : ""

/** The lossless wikilink the assistant writes for an item, as the editor's dialect reads it. */
export const referenceMarkdown = (kind: string, id: string, label: string): string => {
  const type = kind === "person" ? "user" : kind
  const escaped = label.replaceAll(/[\\`[\]<|#]/g, (char) => `\\${char}`)
  const visible = type === "user" ? `@${escaped}` : /^[@~]/.test(escaped) ? `\\${escaped}` : escaped
  const validId = /^[0-9a-fA-F-]{1,64}$/.test(id) ? id : ""
  return `[[${visible}]]<!--audit:${type}:${validId}-->`
}

const caption = (props: Element["props"]) => {
  const text = str(props["caption"]).trim()
  return text === "" ? [] : [text]
}

const actionText = (label: string, action: Value | undefined): string | null => {
  const steps = isAction(action) ? (action.name === "Action" ? list(action.args[0]) : [action]) : []
  for (const step of steps) {
    if (!isAction(step)) continue
    if (step.name === "OpenUrl") {
      const href = safeLink(str(step.args[0]))
      if (href === null) continue
      const host = linkHost(href)
      return `[${label.replaceAll(/[[\]]/g, "")}](${href})${host === null ? "" : ` (${host})`}`
    }
    if (step.name === "Copy") {
      const text = str(step.args[0])
      return text.includes("\n")
        ? `${label}:\n\n\`\`\`\n${text.replaceAll("```", "ʼʼʼ")}\n\`\`\``
        : `${label}: \`${text.replaceAll("`", "ʼ")}\``
    }
  }
  return null
}

/** One value as Markdown blocks. Unknown components keep the text they carry. */
const blocks = (value: Value | undefined): Array<string> => {
  if (value === undefined || value === null || typeof value === "boolean") return []
  if (typeof value === "string") return value.trim() === "" ? [] : [value]
  if (typeof value === "number") return [number(value)]
  if (Array.isArray(value)) return value.flatMap((item) => blocks(item))
  if (isObject(value)) return value.entries.flatMap(([, entry]) => blocks(entry))
  if (!isElement(value)) return []
  const { props } = value
  switch (value.name) {
    case "Stack":
      return blocks(props["children"])
    case "Text":
      return blocks(props["markdown"])
    case "Heading": {
      const level = Number(str(props["level"])) || 3
      const text = oneLine(str(props["text"]))
      return text === "" ? [] : [`${"#".repeat(Math.min(Math.max(level, 2), 4))} ${text}`]
    }
    case "List": {
      const ordered = props["ordered"] === true
      return [
        list(props["items"])
          .map((item, index) => {
            const [first = "", ...rest] = str(item).split("\n")
            const marker = ordered ? `${index + 1}. ` : "- "
            return [marker + first, ...rest.map((line) => " ".repeat(marker.length) + line)].join(
              "\n",
            )
          })
          .join("\n"),
      ].filter((text) => text !== "")
    }
    case "Table": {
      const header = list(props["columns"]).map(cell)
      const rows = list(props["rows"]).map((row) => list(row).map(cell))
      return [table(header, rows), ...caption(props)].filter((text) => text !== "")
    }
    case "Figures":
      return [
        list(props["items"])
          .filter(isElement)
          .map((figure) => {
            const note = str(figure.props["note"])
            return `- **${oneLine(str(figure.props["label"]))}:** ${oneLine(str(figure.props["value"]))}${note === "" ? "" : ` (${oneLine(note)})`}`
          })
          .join("\n"),
      ].filter((text) => text !== "")
    case "Figure":
    case "Badge":
    case "Series":
    case "Tab":
    case "TextField":
    case "SelectField":
    case "Checkbox":
    case "Button":
      return blocks(itemList([value]))
    case "BarChart":
    case "LineChart": {
      const unit = str(props["unit"])
      const series = list(props["series"]).filter(isElement)
      const header = [
        "",
        ...series.map((entry) => cell(entry.props["name"]) + (unit === "" ? "" : ` (${unit})`)),
      ]
      const rows = list(props["labels"]).map((label, index) => [
        cell(label),
        ...series.map((entry) => {
          const point = list(entry.props["values"])[index]
          return typeof point === "number" ? number(point) : ""
        }),
      ])
      return [`**${oneLine(str(props["title"]))}**`, table(header, rows), ...caption(props)]
    }
    case "ShareChart": {
      const unit = str(props["unit"])
      const values = list(props["values"]).map((entry) =>
        typeof entry === "number" && entry > 0 ? entry : 0,
      )
      const total = values.reduce((sum, entry) => sum + entry, 0)
      const rows = list(props["labels"]).map((label, index) => {
        const entry = values[index] ?? 0
        return [
          cell(label),
          number(entry) + (unit === "" ? "" : ` ${unit}`),
          total === 0 ? "" : `${Math.round((entry / total) * 100)}%`,
        ]
      })
      return [`**${oneLine(str(props["title"]))}**`, table(["", "", "%"], rows), ...caption(props)]
    }
    case "Tabs":
      return list(props["tabs"])
        .filter(isElement)
        .flatMap((tab) => [
          `**${oneLine(str(tab.props["label"]))}**`,
          ...blocks(tab.props["children"]),
        ])
    case "Section":
      return [`**${oneLine(str(props["title"]))}**`, ...blocks(props["children"])]
    case "Callout": {
      const kind = str(props["kind"]) || "note"
      const title = oneLine(str(props["title"]))
      const body = str(props["text"])
        .split("\n")
        .map((line) => `> ${line}`.trimEnd())
      return [
        [
          `> [!${/^[a-z]+$/.test(kind) ? kind : "note"}]${title === "" ? "" : ` ${title}`}`,
          ...body,
        ].join("\n"),
      ]
    }
    case "Badges": {
      const labels = list(props["items"])
        .filter(isElement)
        .map((badge) => oneLine(str(badge.props["text"])))
      return labels.length === 0 ? [] : [labels.join(" · ")]
    }
    case "Progress": {
      const amount = typeof props["value"] === "number" ? props["value"] : 0
      const max = typeof props["max"] === "number" && props["max"] > 0 ? props["max"] : 100
      const share = Math.round((Math.min(Math.max(amount, 0), max) / max) * 100)
      return [`${oneLine(str(props["label"]))}: ${number(amount)} / ${number(max)} (${share}%)`]
    }
    case "Buttons":
      return blocks(itemList(list(props["items"])))
    case "Form": {
      const fields = list(props["fields"]).filter(isElement)
      return [...blocks(itemList(fields)), ...blocks(itemList(list(props["buttons"])))]
    }
    case "Reference": {
      const kind = str(props["kind"])
      if (!(REFERENCE_KINDS as ReadonlyArray<string>).includes(kind)) return blocks(props["label"])
      return [referenceMarkdown(kind, str(props["id"]), oneLine(str(props["label"])))]
    }
    default:
      return value.args.flatMap((arg) => blocks(arg))
  }
}

/** Items that are not blocks themselves (figures, buttons, fields) as one list. */
const itemList = (items: ReadonlyArray<Value>): Value => {
  const lines = items.filter(isElement).flatMap((item): Array<string> => {
    const label = oneLine(str(item.props["label"] ?? item.props["text"] ?? item.props["name"]))
    switch (item.name) {
      case "Button": {
        const text = actionText(label, item.props["action"])
        return text === null ? [] : [`- ${text}`]
      }
      case "SelectField":
        return [
          `- ${label}: ${list(item.props["options"])
            .map((option) => oneLine(str(option)))
            .join(" / ")}`,
        ]
      case "Series":
        return [
          `- ${label}: ${list(item.props["values"])
            .map((entry) => (typeof entry === "number" ? number(entry) : ""))
            .join(", ")}`,
        ]
      case "Tab":
        return [
          `- ${label}`,
          ...blocks(item.props["children"]).map((block) => `  ${block.replaceAll("\n", "\n  ")}`),
        ]
      default:
        return label === "" ? [] : [`- ${label}`]
    }
  })
  return lines.length === 0 ? null : lines.join("\n")
}

const clamp = (text: string) =>
  text.length <= MAX_TEXT_CHARS ? text : `${text.slice(0, MAX_TEXT_CHARS).trimEnd()}\n\n…`

/**
 * The root element of a program, evaluated within the same bounds as its text version (references
 * once per path, `MAX_DEPTH`, `MAX_ELEMENTS`): what a renderer draws once `inspectProgram` passed
 * it. `null` without a root.
 */
export const programTree = (program: string): Element | null => {
  const statements = readStatements(program)
  const entry = entryOf(statements)
  if (entry === undefined) return null
  const root = evaluator(statements)(entry, 0, new Set(["root"]))
  return isElement(root) ? root : null
}

/** The text version of one program. */
export const programToMarkdown = (program: string): string => {
  const statements = readStatements(program)
  const evaluate = evaluator(statements)
  const entry = entryOf(statements)
  const roots = entry === undefined ? [...statements.values()] : [entry]
  return clamp(
    roots
      .flatMap((root) => blocks(evaluate(root, 0, new Set(["root"]))))
      .filter((block) => block.trim() !== "")
      .join("\n\n"),
  )
}

/** A program shown as code: a fence longer than any backtick run inside it. */
const asCode = (program: string): string => {
  const longest = Math.max(2, ...(program.match(/`+/g) ?? []).map((run) => run.length))
  const fence = "`".repeat(longest + 1)
  return `${fence}text\n${program}\n${fence}`
}

const versionAt = (answer: string, depth: number): string => {
  const text = splitAnswer(answer)
    .map((segment) =>
      segment.kind === "markdown"
        ? segment.text.trim()
        : depth < MAX_DEPTH
          ? programToMarkdown(segment.program)
          : asCode(segment.program),
    )
    .filter((part) => part !== "")
    .join("\n\n")
  // A program's strings may hold another block, which the text version would bring out.
  return hasGeneratedBlocks(text) ? versionAt(text, depth + 1) : text
}

/**
 * An answer with every generated block replaced by its text version: plain Markdown, with no block
 * left even when a program's strings hold one (past `MAX_DEPTH` such levels, it stays as code).
 */
export const textVersion = (answer: string): string => versionAt(answer, 0)
