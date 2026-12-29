/**
 * Syntax colours for code blocks, in the editor and in rendered rich text. The Lezer grammar of a
 * language loads the first time a block in it shows, and never with the app: until it arrives the
 * code shows plain. Only decorations (classes `tok-*`), so the document and its Markdown stay as
 * typed. Unknown languages, Mermaid and components' blocks stay plain.
 */
import type { Parser } from "@lezer/common"

const GRAMMARS: Readonly<Record<string, () => Promise<Parser>>> = {
  javascript: () => import("@lezer/javascript").then((module) => module.parser),
  jsx: () =>
    import("@lezer/javascript").then((module) => module.parser.configure({ dialect: "jsx" })),
  typescript: () =>
    import("@lezer/javascript").then((module) => module.parser.configure({ dialect: "ts" })),
  tsx: () =>
    import("@lezer/javascript").then((module) => module.parser.configure({ dialect: "jsx ts" })),
  css: () => import("@lezer/css").then((module) => module.parser),
  html: () => import("@lezer/html").then((module) => module.parser),
  markdown: () => import("@lezer/markdown").then((module) => module.parser),
}

/** Names people write after the fence, for the grammars there are. */
const ALIASES: Readonly<Record<string, string>> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "javascript",
  ts: "typescript",
  mts: "typescript",
  htm: "html",
  xml: "html",
  svg: "html",
  md: "markdown",
  scss: "css",
}

/** The grammar a fence language names, or `null` for one without colours. */
export const codeGrammar = (language: string): string | null => {
  const name = language.trim().toLowerCase()
  const grammar = ALIASES[name] ?? name
  return Object.hasOwn(GRAMMARS, grammar) ? grammar : null
}

/** A coloured run of code: offsets into the code and the classes to draw it with. */
export interface CodeToken {
  readonly from: number
  readonly to: number
  readonly classes: string
}

/** Colours code in one grammar. */
export type Colourer = (code: string) => ReadonlyArray<CodeToken>

/** Longer code stays plain: colouring it would cost more than it helps reading. */
const MAX_CODE = 50_000

const loaded = new Map<string, Colourer>()
const loading = new Map<string, Promise<Colourer | null>>()

/** The colourer of a grammar once loaded; starts nothing. */
export const loadedGrammar = (grammar: string): Colourer | undefined => loaded.get(grammar)

/** Loads a grammar (and the highlighter) once; a failed load is tried again by the next block. */
export const loadGrammar = (grammar: string): Promise<Colourer | null> => {
  const ready = loaded.get(grammar)
  if (ready !== undefined) return Promise.resolve(ready)
  const load = GRAMMARS[grammar]
  if (load === undefined) return Promise.resolve(null)
  const pending =
    loading.get(grammar) ??
    Promise.all([load(), import("@lezer/highlight")]).then(
      ([parser, { classHighlighter, highlightTree }]) => {
        const colour: Colourer = (code) => {
          if (code.length > MAX_CODE) return []
          const tokens: CodeToken[] = []
          highlightTree(parser.parse(code), classHighlighter, (from, to, classes) => {
            tokens.push({ from, to, classes })
          })
          return tokens
        }
        loaded.set(grammar, colour)
        loading.delete(grammar)
        return colour
      },
      () => {
        loading.delete(grammar)
        return null
      },
    )
  loading.set(grammar, pending)
  return pending
}
