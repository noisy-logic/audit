import type katex from "katex"
import type { KatexOptions } from "katex"

export type Katex = typeof katex

/**
 * KaTeX settings for every formula. `trust: false` refuses `\href`, `\url`, `\includegraphics` and
 * the `\html*` commands, so a formula cannot add links, images or attributes; `maxSize` caps
 * user-set sizes (in em) and `maxExpand` stops runaway macros, so a hostile formula cannot hang the
 * tab or cover the page.
 */
export const KATEX_OPTIONS = {
  throwOnError: true,
  trust: false,
  maxSize: 20,
  maxExpand: 500,
  strict: "ignore",
  output: "htmlAndMathml",
} as const satisfies KatexOptions

let loaded: Katex | null = null
let loading: Promise<Katex> | null = null

/**
 * KaTeX and its stylesheet, fetched on the first formula and kept for the session. They stay out
 * of the app shell (`check:bundle` guards it). A failed fetch is retried by the next formula.
 */
export const loadKatex = (): Promise<Katex> => {
  loading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(
    ([module]) => {
      loaded = module.default
      return loaded
    },
    (error: unknown) => {
      loading = null
      throw error
    },
  )
  return loading
}

/**
 * Forgets the loaded KaTeX so the next formula starts from a cold loader. Test files share one
 * module registry, so a test of the loading state cannot rely on running first.
 */
export const resetKatexLoader = (): void => {
  loaded = null
  loading = null
}

/** KaTeX if it has loaded already, else `null`. */
export const loadedKatex = (): Katex | null => loaded

export type MathResult = { readonly html: string } | { readonly error: string }

/** Renders TeX to KaTeX's markup, or the parse error's message. Never throws. */
export const renderMath = (katex: Katex, latex: string, display: boolean): MathResult => {
  try {
    return { html: katex.renderToString(latex, { ...KATEX_OPTIONS, displayMode: display }) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}
