/**
 * An assistant answer is Markdown with generated blocks: fenced code blocks whose info string is
 * `openui-lang` (or `openui`) hold an OpenUI Lang program. This module only finds the fences; it
 * imports nothing, so the app can tell whether an answer needs the renderer before loading it.
 *
 * Fences follow CommonMark: three or more backticks or tildes, indented at most three spaces, closed
 * by a run of the same character at least as long. Other code blocks are skipped whole, so a
 * program quoted inside a ```markdown block stays code.
 */

/** Info strings that mark a generated block. */
export const BLOCK_LANGUAGES: ReadonlyArray<string> = ["openui-lang", "openui"]

export type Segment =
  | { readonly kind: "markdown"; readonly text: string }
  | {
      readonly kind: "block"
      readonly program: string
      /** False while the closing fence has not arrived (streaming, or a stopped turn). */
      readonly closed: boolean
    }

const OPENER = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`\n]*$/
const TILDE_OPENER = /^ {0,3}(~{3,})[ \t]*(\S*).*$/

/** The fence a line opens, if any. */
const openerOf = (line: string): { readonly run: string; readonly info: string } | null => {
  const match = OPENER.exec(line) ?? TILDE_OPENER.exec(line)
  if (match === null) return null
  return { run: match[1] ?? "", info: (match[2] ?? "").toLowerCase() }
}

const closes = (line: string, run: string): boolean => {
  const char = run[0] ?? "`"
  const match = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)
  return (
    match !== null && (match[1] ?? "").startsWith(char) && (match[1] ?? "").length >= run.length
  )
}

/** A partial last line that may still become a fence line once the rest of it streams in. */
const mayBecomeFence = (line: string): boolean => /^ {0,3}(`+|~+)[^\n]*$/.test(line)

/**
 * Splits an answer into Markdown and generated blocks, in order. With `streaming`, a last line
 * that is still arriving and could turn out to be a fence is held back, so a half-written fence
 * never shows as text and a half-written closing fence never reaches a program.
 */
export const splitAnswer = (
  text: string,
  options: { readonly streaming?: boolean } = {},
): ReadonlyArray<Segment> => {
  const lines = text.split("\n")
  // Without a trailing newline the last line may still be growing.
  const partial = options.streaming === true && !text.endsWith("\n") ? lines.length - 1 : -1
  const segments: Array<Segment> = []
  let markdown: Array<string> = []
  const flushMarkdown = () => {
    const joined = markdown.join("\n")
    if (joined.trim() !== "") segments.push({ kind: "markdown", text: joined })
    markdown = []
  }
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ""
    if (index === partial && mayBecomeFence(line)) break
    const opener = openerOf(line)
    if (opener === null) {
      markdown.push(line)
      index += 1
      continue
    }
    const isBlock = BLOCK_LANGUAGES.includes(opener.info)
    const body: Array<string> = []
    let closed = false
    let next = index + 1
    while (next < lines.length) {
      const inner = lines[next] ?? ""
      if (next === partial && mayBecomeFence(inner)) {
        next = lines.length
        break
      }
      if (closes(inner, opener.run)) {
        closed = true
        next += 1
        break
      }
      body.push(inner)
      next += 1
    }
    if (isBlock) {
      flushMarkdown()
      segments.push({ kind: "block", program: body.join("\n"), closed })
    } else {
      markdown.push(line, ...body)
      if (closed) markdown.push(lines[next - 1] ?? "")
    }
    index = next
  }
  flushMarkdown()
  return segments
}

/** Whether `text` holds at least one generated block, closed or not. */
export const hasGeneratedBlocks = (text: string): boolean =>
  /(^|\n) {0,3}(`{3,}|~{3,})[ \t]*openui/i.test(text) &&
  splitAnswer(text).some((segment) => segment.kind === "block")
