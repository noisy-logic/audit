/**
 * CSS from mail, reduced to what lays out text: a property allow list, values without functions
 * that fetch or compute (`url()`, `image-set()`, `expression()`, `var()`…), no escapes, no
 * `position` other than `static` or `relative`, and only `@media` blocks.
 */
import {
  type AtRule,
  type ChildNode,
  type Container,
  type Declaration,
  parse,
  type Root,
} from "postcss"

const PROPERTIES = new Set([
  "background-color",
  "border",
  "border-bottom",
  "border-bottom-color",
  "border-bottom-left-radius",
  "border-bottom-right-radius",
  "border-bottom-style",
  "border-bottom-width",
  "border-collapse",
  "border-color",
  "border-left",
  "border-left-color",
  "border-left-style",
  "border-left-width",
  "border-radius",
  "border-right",
  "border-right-color",
  "border-right-style",
  "border-right-width",
  "border-spacing",
  "border-style",
  "border-top",
  "border-top-color",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-top-style",
  "border-top-width",
  "border-width",
  "box-sizing",
  "caption-side",
  "clear",
  "color",
  "column-gap",
  "direction",
  "display",
  "empty-cells",
  "float",
  "font",
  "font-family",
  "font-size",
  "font-style",
  "font-variant",
  "font-weight",
  "gap",
  "height",
  "letter-spacing",
  "line-height",
  "list-style",
  "list-style-position",
  "list-style-type",
  "margin",
  "margin-bottom",
  "margin-left",
  "margin-right",
  "margin-top",
  "max-height",
  "max-width",
  "min-height",
  "min-width",
  "outline",
  "overflow",
  "overflow-wrap",
  "overflow-x",
  "overflow-y",
  "padding",
  "padding-bottom",
  "padding-left",
  "padding-right",
  "padding-top",
  "position",
  "row-gap",
  "table-layout",
  "text-align",
  "text-decoration",
  "text-decoration-color",
  "text-decoration-line",
  "text-decoration-style",
  "text-indent",
  "text-overflow",
  "text-transform",
  "unicode-bidi",
  "vertical-align",
  "visibility",
  "white-space",
  "width",
  "word-break",
  "word-spacing",
  "word-wrap",
])

/** Functions a value may call; anything else (`url`, `image-set`, `expression`, `var`…) is refused. */
const FUNCTIONS: Record<string, true> = {
  rgb: true,
  rgba: true,
  hsl: true,
  hsla: true,
  calc: true,
  min: true,
  max: true,
  clamp: true,
}

const SAFE_CHARACTERS = /^[-\w\s#.,%()'"/!+*]*$/

/** Whether `value` is safe for `property` (lowercase). */
export const isSafeDeclaration = (property: string, value: string): boolean => {
  if (!PROPERTIES.has(property)) return false
  if (value.length > 500 || !SAFE_CHARACTERS.test(value)) return false
  for (const match of value.matchAll(/([-\w]*)\s*\(/g)) {
    if (FUNCTIONS[(match[1] ?? "").toLowerCase()] !== true) return false
  }
  if (property === "position") return /^\s*(static|relative)\s*(!important)?\s*$/i.test(value)
  return true
}

/** A pattern sanitize-html can call `test` on, deciding by a function instead of a regex. */
class Rule extends RegExp {
  constructor(private readonly property: string) {
    super("")
  }
  override test(value: string): boolean {
    return isSafeDeclaration(this.property, value)
  }
}

/** Inline `style` values follow the same rule as `<style>` blocks, as sanitize-html's patterns. */
export const styleAttributeRules = (): Record<string, Array<RegExp>> =>
  Object.fromEntries([...PROPERTIES].map((property) => [property, [new Rule(property)]]))

const SAFE_SELECTOR = /^[-\w\s#.,:>+~*()[\]="'|^$]*$/

const cleanContainer = (container: Container<ChildNode>, depth: number): void => {
  container.each((node) => {
    if (node.type === "comment") {
      node.remove()
    } else if (node.type === "decl") {
      const declaration = node as Declaration
      if (!isSafeDeclaration(declaration.prop.toLowerCase(), declaration.value))
        declaration.remove()
    } else if (node.type === "rule") {
      // Rules nest at most inside one `@media` and one parent rule; deeper ones are dropped
      // rather than walked, so the walk's depth stays bounded.
      if (depth > 2 || !SAFE_SELECTOR.test(node.selector) || node.selector.length > 1000) {
        node.remove()
      } else {
        cleanContainer(node, depth + 1)
        if (node.nodes.length === 0) node.remove()
      }
    } else if (node.type === "atrule") {
      const rule = node as AtRule
      if (
        rule.name.toLowerCase() !== "media" ||
        depth > 0 ||
        !/^[-\w\s(),:.]*$/.test(rule.params)
      ) {
        rule.remove()
      } else {
        cleanContainer(rule, depth + 1)
        if ((rule.nodes ?? []).length === 0) rule.remove()
      }
    }
  })
}

/** The safe part of a style sheet, empty when it cannot be parsed. Never contains `<`. */
export const sanitizeStyleSheet = (css: string): string => {
  let root: Root
  try {
    root = parse(css)
  } catch {
    return ""
  }
  // Declarations directly at the top level are not valid CSS; postcss keeps them, rules drop them.
  root.each((node) => {
    if (node.type === "decl") node.remove()
  })
  cleanContainer(root, 0)
  const out = root.toString()
  return out.includes("<") || out.includes("\\") ? "" : out
}
