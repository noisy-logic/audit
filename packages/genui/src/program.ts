/**
 * Reading one OpenUI Lang program as untrusted input: its statements, a bounded walk over them,
 * and the check that decides whether the program renders or is shown as its text version.
 */
import { type ASTNode, createParser, parseExpression, split, tokenize } from "@openuidev/lang-core"
import { ROOT_COMPONENT } from "./names.ts"
import { SCHEMA } from "./schema.gen.ts"
import { isComponent } from "./schema.ts"
import { MAX_DEPTH, MAX_ELEMENTS, MAX_PROGRAM_CHARS } from "./limits.ts"

/** Action steps a program may use; anything else (`@Run`, `@Set`, `@Reset`, …) is refused. */
export const ALLOWED_ACTIONS: ReadonlyArray<string> = ["ToAssistant", "OpenUrl", "Copy"]

/** Every step name the language knows, allowed or not, so a walk can tell steps from components. */
const ACTION_NAMES = new Set([...ALLOWED_ACTIONS, "Run", "Set", "Reset", "Action"])

export const isActionCall = (node: Extract<ASTNode, { k: "Comp" }>): boolean =>
  node.fn === true || ACTION_NAMES.has(node.name)

/** The program's statements by name; a later statement replaces an earlier one of the same name. */
export const readStatements = (program: string): ReadonlyMap<string, ASTNode> => {
  const statements = new Map<string, ASTNode>()
  try {
    for (const statement of split(tokenize(program))) {
      try {
        statements.set(statement.id, parseExpression(statement.tokens))
      } catch {
        // A statement that does not parse is left out, as the renderer leaves it out.
      }
    }
  } catch {
    // Text that does not tokenize has no statements.
  }
  return statements
}

/** The statement a program starts from: `root`, else the first one calling the root component. */
export const entryOf = (statements: ReadonlyMap<string, ASTNode>): ASTNode | undefined => {
  const root = statements.get("root")
  if (root !== undefined) return root
  for (const node of statements.values()) {
    if (node.k === "Comp" && node.name === ROOT_COMPONENT) return node
  }
  return undefined
}

export interface WalkStats {
  readonly elements: number
  readonly depth: number
  readonly components: ReadonlySet<string>
  readonly actions: ReadonlySet<string>
  /** Node kinds that are expressions rather than data: variables, operators, member access. */
  readonly expressions: ReadonlySet<string>
  readonly truncated: boolean
  /** A reference that leads back to a statement on its own path. */
  readonly cyclic: boolean
}

const DATA_KINDS = new Set(["Comp", "Str", "Num", "Bool", "Null", "Arr", "Obj", "Ref"])

/**
 * Walks from the entry through references, counting what a renderer would build. References are
 * followed once per path (a cycle ends the path), and the walk stops past `MAX_ELEMENTS` or
 * `MAX_DEPTH`, so a hostile program cannot make it expensive.
 */
export const walkProgram = (statements: ReadonlyMap<string, ASTNode>): WalkStats => {
  let elements = 0
  let deepest = 0
  let truncated = false
  let cyclic = false
  const components = new Set<string>()
  const actions = new Set<string>()
  const expressions = new Set<string>()
  const visit = (node: ASTNode, depth: number, path: ReadonlySet<string>): void => {
    if (truncated) return
    if (depth > MAX_DEPTH || elements > MAX_ELEMENTS) {
      truncated = true
      return
    }
    deepest = Math.max(deepest, depth)
    switch (node.k) {
      case "Comp":
        if (isActionCall(node)) actions.add(node.name)
        else {
          elements += 1
          components.add(node.name)
        }
        for (const arg of node.args) visit(arg, depth + 1, path)
        return
      case "Arr":
        for (const element of node.els) visit(element, depth + 1, path)
        return
      case "Obj":
        for (const [, value] of node.entries) visit(value, depth + 1, path)
        return
      case "Ref": {
        const target = statements.get(node.n)
        if (target === undefined) return
        if (path.has(node.n)) {
          cyclic = true
          return
        }
        visit(target, depth + 1, new Set([...path, node.n]))
        return
      }
      default:
        if (!DATA_KINDS.has(node.k)) expressions.add(node.k)
    }
  }
  const entry = entryOf(statements)
  if (entry !== undefined) visit(entry, 0, new Set(["root"]))
  return { elements, depth: deepest, components, actions, expressions, truncated, cyclic }
}

const parser = createParser(SCHEMA, ROOT_COMPONENT)

export type ProgramProblem =
  | "too-large"
  | "too-deep"
  | "cycle"
  | "marker"
  | "no-root"
  | "invalid"
  | "unknown-component"
  | "action"
  | "data"
  | "expression"

/**
 * Problems that stop a program from rendering even while it streams: nothing that arrives later
 * can undo them. The others (no root yet, a prop still incomplete) may be fixed by the rest of the
 * stream, so they count only once it ends.
 */
const STREAMING_PROBLEMS: ReadonlySet<ProgramProblem> = new Set([
  "too-large",
  "too-deep",
  "cycle",
  "marker",
  "action",
  "data",
  "expression",
])

/**
 * Whether a program may render. Anything outside the library is refused: unknown components, props
 * the schema rejects, queries, mutations, variables, expressions, stored-message markers and
 * actions other than asking, opening a link and copying. A refused program is shown as its text
 * version. With `streaming`, only problems the rest of the stream cannot fix are reported.
 */
export const inspectProgram = (
  program: string,
  options: { readonly streaming?: boolean } = {},
): ReadonlyArray<ProgramProblem> => {
  if (program.length > MAX_PROGRAM_CHARS) return ["too-large"]
  const problems = new Set<ProgramProblem>()
  // Marker lines would make the renderer read the text as a stored message, not a program.
  if (program.includes("]]>openui:")) problems.add("marker")
  const result = parser.parse(program)
  if (result.root === null) problems.add("no-root")
  for (const error of result.meta.errors) {
    if (error.severity === "warning") continue
    problems.add(error.code === "unknown-component" ? "unknown-component" : "invalid")
  }
  if (
    result.queryStatements.length > 0 ||
    result.mutationStatements.length > 0 ||
    Object.keys(result.stateDeclarations).length > 0
  ) {
    problems.add("data")
  }
  const stats = walkProgram(readStatements(program))
  if (stats.truncated) problems.add("too-deep")
  if (stats.cyclic) problems.add("cycle")
  for (const name of stats.components) {
    if (!isComponent(name)) problems.add("unknown-component")
  }
  for (const name of stats.actions) {
    if (name !== "Action" && !ALLOWED_ACTIONS.includes(name)) problems.add("action")
  }
  if (stats.expressions.size > 0) problems.add("expression")
  const found = [...problems]
  return options.streaming === true
    ? found.filter((problem) => STREAMING_PROBLEMS.has(problem))
    : found
}
