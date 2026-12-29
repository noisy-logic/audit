/**
 * The look's static check (`bun run lint`): every surface uses the tokens and recipes of
 * src/tokens.css, so the interface cannot drift back into one-off values.
 *
 * It reads the kit and every workspace package that depends on it, and refuses:
 * - class names off the scales: arbitrary lengths and colours (`h-[37px]`, `bg-[#fff]`), Tailwind
 *   palette colours (`bg-red-500`), radii, type steps and shadows the tokens do not define, spacing
 *   off the 2 px grid, control heights other than 20/26/36/40 px (44 px on touch), bold weights;
 * - a border together with a shadow in one class list or CSS rule (edges of raised surfaces are
 *   rings, which are shadows themselves);
 * - colour transitions (hovers are instant) in classes and CSS;
 * - colour literals anywhere but the token file, in CSS and in TypeScript strings alike.
 */
import { parseSync, traverse, type types as t } from "@babel/core"
import { Glob } from "bun"
import { dirname, join, relative } from "node:path"

export type Problem = { file: string; line: number; message: string }

const TOKEN_FILE = "packages/kit/src/tokens.css"

const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black"
const COLOUR_PREFIX =
  "bg|text|border(?:-[xytblrse])?|ring|inset-ring|outline|fill|stroke|from|via|to|divide|decoration|accent|caret|placeholder|shadow"
const PALETTE_COLOUR = new RegExp(`^(?:${COLOUR_PREFIX})-(?:${PALETTE})(?:-\\d+)?(?:\\/\\d+)?$`)
/** A hex colour, never a task's ref (`web#131`, whose `#` follows its project's address). */
const RAW_COLOUR =
  /(?<![\p{L}\p{N}_-])#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/iu
const NAMED_COLOUR = new RegExp(
  `(?:^|[\\s:,(])(?:${PALETTE}|grey|silver|maroon|navy|olive|aqua|lightgray|darkgray)(?=$|[\\s;,)])`,
  "i",
)
const ARBITRARY_RAW =
  /\[[^\]]*(?:\d(?:px|rem|em|%|vh|vw|dvh|svh|ch|ms|s)\b|#|rgba?\(|hsla?\(|oklch\(|oklab\()/
const RADIUS = /^rounded(?:-(?:[setblr]{1,2}))?(?:-(.+))?$/
const RADII = new Set(["sm", "md", "lg", "xl", "full", "none"])
const TEXT_SIZE = /^text-(\d?xs|sm|base|lg|\d?xl|\d+)$/
const TEXT_SIZES = new Set(["xs", "sm", "base", "lg", "xl", "2xl", "3xl"])
const SHADOW = /^shadow(?:-(2xs|xs|sm|md|lg|xl|2xl|inner|dialog|none))?$/
const SHADOWS = new Set(["xs", "lg", "dialog", "none"])
const SPACED =
  /^-?(?:h|w|size|min-h|min-w|max-h|max-w|p|px|py|pt|pb|ps|pe|pl|pr|m|mx|my|mt|mb|ms|me|ml|mr|gap|gap-x|gap-y|top|left|right|bottom|start|end|inset|inset-x|inset-y|space-x|space-y|translate-x|translate-y|scroll-m|scroll-mt|scroll-p)-(\d+(?:\.\d+)?)$/
const BORDER_WIDTH = /^border(?:-[xytblrse])?(?:-\d+)?$/
const BOLD = /^font-(?:bold|extrabold|black)$/
const COLOUR_TRANSITION = /^transition(?:-(?:all|colors|shadow))?$/
const CONTROL_BUILD = /^(?:btn-primary|btn-danger|field-ring)$/
// 20, 26, 36 and 40 px; 34 px is the sidebar row and its search field, 44 px the touch minimum.
const CONTROL_HEIGHTS = new Set(["5", "6.5", "8.5", "9", "10", "11"])

/** The utility of a class name, without variants, important marks and negative signs. */
const utilityOf = (name: string) => {
  let depth = 0
  let start = 0
  for (let i = 0; i < name.length; i++) {
    const c = name[i]
    if (c === "[" || c === "(") depth++
    else if (c === "]" || c === ")") depth--
    else if (c === ":" && depth === 0) start = i + 1
  }
  return name.slice(start).replace(/^!|!$/g, "")
}

/** Problems in one class list (one string, or the strings of one `cx` call). */
export const checkClasses = (classes: string): Array<string> => {
  const problems: Array<string> = []
  // Prose (labels, messages) is not a class list: class names have no capitals outside brackets.
  if (/[A-Z]/.test(classes.replace(/\[[^\]]*\]/g, ""))) return problems
  // Variants under which a border or a shadow applies; "" is every state and width.
  const borders = new Set<string>()
  const shadows = new Set<string>()
  let control = false
  const heights: Array<string> = []
  for (const name of classes.split(/\s+/)) {
    if (name === "" || !/^[!\w-][\w:\-[\]=./()%&>*@!,'"#]*$/.test(name)) continue
    const utility = utilityOf(name)
    const bare = utility.replace(/^-/, "")
    if (ARBITRARY_RAW.test(utility)) problems.push(`\`${name}\`: raw value; use a token`)
    if (PALETTE_COLOUR.test(bare)) problems.push(`\`${name}\`: colour outside the tokens`)
    const radius = RADIUS.exec(bare)
    if (radius !== null && !RADII.has(radius[1] ?? "")) {
      problems.push(`\`${name}\`: radius off the scale (sm, md, lg, xl, full)`)
    }
    const text = TEXT_SIZE.exec(bare)
    if (text !== null && !TEXT_SIZES.has(text[1] ?? "")) {
      problems.push(`\`${name}\`: type step off the scale`)
    }
    const shade = SHADOW.exec(bare)
    if (shade !== null) {
      if (!SHADOWS.has(shade[1] ?? ""))
        problems.push(`\`${name}\`: elevation off the scale (xs, lg, dialog)`)
      if (shade[1] !== "none") shadows.add(name.slice(0, name.length - utility.length))
    }
    const spaced = SPACED.exec(utility)
    if (spaced !== null && !Number.isInteger(Number(spaced[1]) * 2)) {
      problems.push(`\`${name}\`: off the 2 px grid`)
    }
    if (bare.startsWith("h-") && name === utility) heights.push(bare.slice(2))
    if (BORDER_WIDTH.test(bare)) borders.add(name.slice(0, name.length - utility.length))
    if (BOLD.test(bare)) problems.push(`\`${name}\`: never bold; use semibold`)
    if (COLOUR_TRANSITION.test(bare)) {
      problems.push(`\`${name}\`: hovers are instant; transition transform or opacity only`)
    }
    if (CONTROL_BUILD.test(bare)) control = true
  }
  const together = [...borders].some((variant) =>
    variant === "" ? shadows.size > 0 : shadows.has(variant) || shadows.has(""),
  )
  if (together) problems.push("border with a shadow: draw the edge with a ring")
  if (control) {
    for (const height of heights) {
      if (!CONTROL_HEIGHTS.has(height))
        problems.push(`\`h-${height}\`: controls are 20, 26, 36 or 40 px`)
    }
  }
  return problems
}

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length

/** Problems in a stylesheet. */
export const checkCss = (file: string, text: string): Array<Problem> => {
  const problems: Array<Problem> = []
  // Comments may name what they forbid; blank them out, keeping offsets for line numbers.
  const source = text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
  const tokens = file.endsWith(TOKEN_FILE)
  const declarations = /([\w-]+)\s*:\s*([^;{}]+)/g
  for (const match of source.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const body = match[2] ?? ""
    const at = (match.index ?? 0) + (match[1]?.length ?? 0)
    let border = false
    let shadow = false
    for (const declaration of body.matchAll(declarations)) {
      const property = declaration[1] ?? ""
      const value = (declaration[2] ?? "").trim()
      const line = lineOf(source, at + (declaration.index ?? 0))
      if (
        !tokens &&
        !property.startsWith("--") &&
        (RAW_COLOUR.test(value) || NAMED_COLOUR.test(value))
      ) {
        problems.push({
          file,
          line,
          message: `\`${property}: ${value}\`: colour outside the tokens`,
        })
      }
      if (
        /^border(?:-(?:top|right|bottom|left|inline|block))?(?:-width)?$/.test(property) &&
        !/^(?:none|0)$/.test(value)
      ) {
        border = true
      }
      if (property === "box-shadow" && value !== "none") shadow = true
      if (property === "transition" || property === "transition-property") {
        if (/\b(?:all|color|background|background-color|border-color|box-shadow)\b/.test(value)) {
          problems.push({ file, line, message: `\`${property}: ${value}\`: hovers are instant` })
        }
      }
      if (property === "font-weight" && /^(?:bold|bolder|[7-9]00)$/.test(value)) {
        problems.push({ file, line, message: "never bold; use semibold" })
      }
    }
    if (border && shadow) {
      problems.push({
        file,
        line: lineOf(source, at),
        message: "border with a shadow: draw the edge with a ring",
      })
    }
  }
  for (const apply of source.matchAll(/@apply\s+([^;]+);/g)) {
    for (const message of checkClasses(apply[1] ?? "")) {
      problems.push({ file, line: lineOf(source, apply.index ?? 0), message })
    }
  }
  return problems
}

/** Problems in a TypeScript or TSX module: its strings are class lists or style values. */
export const checkScript = (file: string, text: string): Array<Problem> => {
  const problems: Array<Problem> = []
  const ast = parseSync(text, {
    filename: file,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["jsx", "typescript"] },
  })
  if (ast === null) return problems
  const report = (node: t.Node, messages: ReadonlyArray<string>) => {
    for (const message of messages)
      problems.push({ file, line: node.loc?.start.line ?? 0, message })
  }
  const grouped = new WeakSet<t.Node>()
  /**
   * The class lists an expression can produce: one per branch of a conditional, since only one
   * branch applies at a time (`open ? "ring-1 shadow-lg" : "border-e"` is fine).
   */
  const listsOf = (node: t.Node): Array<string> => {
    if (node.type === "StringLiteral") return [node.value]
    if (node.type === "TemplateLiteral")
      return [node.quasis.map((quasi) => quasi.value.cooked ?? "").join(" ")]
    if (node.type === "ConditionalExpression")
      return [...listsOf(node.consequent), ...listsOf(node.alternate)]
    if (node.type === "LogicalExpression") return listsOf(node.right)
    return []
  }
  const markGrouped = (node: t.Node) => {
    grouped.add(node)
    if (node.type === "ConditionalExpression") {
      markGrouped(node.consequent)
      markGrouped(node.alternate)
    } else if (node.type === "LogicalExpression") markGrouped(node.right)
  }
  const checkLiteral = (node: t.Node, value: string) => {
    report(node, checkClasses(value))
    if (RAW_COLOUR.test(value)) report(node, [`\`${value}\`: colour outside the tokens`])
  }
  traverse(ast, {
    CallExpression(path) {
      const callee = path.node.callee
      if (callee.type !== "Identifier" || callee.name !== "cx") return
      // Every combination of branches is one class list; a message found in several is kept once.
      let combinations = [""]
      for (const argument of path.node.arguments) {
        markGrouped(argument)
        const lists = listsOf(argument)
        if (argument.type === "LogicalExpression") lists.push("")
        if (lists.length > 0)
          combinations = combinations.flatMap((before) => lists.map((list) => `${before} ${list}`))
      }
      const messages = new Set(combinations.flatMap((classes) => checkClasses(classes)))
      report(path.node, [...messages])
      for (const classes of combinations) {
        if (RAW_COLOUR.test(classes))
          report(path.node, [`\`${classes.trim()}\`: colour outside the tokens`])
      }
    },
    StringLiteral(path) {
      if (grouped.has(path.node)) return
      if (path.parent.type === "ImportDeclaration" || path.parent.type === "ExportAllDeclaration")
        return
      if (path.parent.type === "ExportNamedDeclaration") return
      checkLiteral(path.node, path.node.value)
    },
    TemplateLiteral(path) {
      if (grouped.has(path.node)) return
      checkLiteral(path.node, path.node.quasis.map((quasi) => quasi.value.cooked ?? "").join(" "))
    },
  })
  return problems
}

const ROOT = join(import.meta.dir, "../..")

/** The kit and every workspace package that depends on it. */
export const checkedPackages = async () => {
  const packages = ["packages/kit"]
  for (const pattern of [
    "apps/*/package.json",
    "packages/*/package.json",
    "components/*/package.json",
  ]) {
    for await (const manifest of new Glob(pattern).scan(ROOT)) {
      const json = (await Bun.file(join(ROOT, manifest)).json()) as Record<
        string,
        Record<string, string> | undefined
      >
      const depends = ["dependencies", "devDependencies"].some(
        (key) => json[key]?.["@audit/kit"] !== undefined,
      )
      if (depends) packages.push(dirname(manifest))
    }
  }
  return packages
}

export const checkRepository = async () => {
  const problems: Array<Problem> = []
  for (const directory of await checkedPackages()) {
    const glob = new Glob("**/*.{css,ts,tsx}")
    for await (const path of glob.scan({ cwd: join(ROOT, directory), onlyFiles: true })) {
      if (path.includes("node_modules/") || path.startsWith("dist/") || path.includes("/dist/"))
        continue
      const file = join(directory, path)
      // This check names what it forbids, and its test feeds it forbidden values on purpose.
      if (file.endsWith("style-check.ts") || file.endsWith("style-check.test.ts")) continue
      // End-to-end specs hold mail fixtures and read computed colours back: data, not interface.
      // The web manifest names the installed app's window colour, which browsers take as a literal.
      if (file.startsWith("apps/web/e2e/") || file === "apps/web/vite.config.ts") continue
      // A component's server and tests keep colours as data (a calendar's own colour): only its
      // browser half is interface.
      if (
        directory.startsWith("components/") &&
        !/^src\/(?:web\/|web\.tsx?$|style\.css$)/.test(path)
      )
        continue
      const text = await Bun.file(join(ROOT, file)).text()
      problems.push(...(file.endsWith(".css") ? checkCss(file, text) : checkScript(file, text)))
    }
  }
  return problems
}

if (import.meta.main) {
  const problems = await checkRepository()
  for (const problem of problems)
    console.error(`${relative(".", join(ROOT, problem.file))}:${problem.line}  ${problem.message}`)
  if (problems.length > 0) {
    console.error(
      `\n${problems.length} style problem${problems.length === 1 ? "" : "s"}; see packages/kit/src/tokens.css.`,
    )
    process.exit(1)
  }
}
