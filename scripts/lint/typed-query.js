/**
 * oxlint plugin `audit`, rule `typed-query`: a query keyed by a text signal goes through
 * `useTypedQuery`.
 *
 * `useQuery` and `useQuerySignal` suspend the nearest `Suspense` while a new key's first answer is
 * on its way. Keyed by what someone types, every key is new: the boundary swaps the field being
 * typed in for its fallback, the field loses focus, and the next letters run the page's
 * shortcuts. A text signal is one made with `createSignal` from a string (`createSignal("")`);
 * calling it anywhere inside the query's options counts as keying the query by it.
 */
const QUERIES = new Set(["useQuery", "useQuerySignal"])

/** Whether `node` is `createSignal("…")` or `createSignal(`…`)`. */
const isTextSignal = (node) =>
  node?.type === "CallExpression" &&
  node.callee.type === "Identifier" &&
  node.callee.name === "createSignal" &&
  (node.arguments[0]?.type === "TemplateLiteral" ||
    (node.arguments[0]?.type === "Literal" && typeof node.arguments[0].value === "string"))

const typedQuery = {
  meta: {
    type: "problem",
    docs: { description: "A query keyed by typed text must not suspend: use useTypedQuery." },
  },
  create(context) {
    const texts = new Set()
    /** The query calls being walked, innermost last. */
    const open = []
    return {
      VariableDeclarator(node) {
        if (node.id.type !== "ArrayPattern" || !isTextSignal(node.init)) return
        const getter = node.id.elements[0]
        if (getter?.type === "Identifier") texts.add(getter.name)
      },
      CallExpression(node) {
        if (node.callee.type !== "Identifier") return
        if (QUERIES.has(node.callee.name)) {
          open.push({ node, reported: false })
          return
        }
        const query = open.at(-1)
        if (query === undefined || query.reported || !texts.has(node.callee.name)) return
        query.reported = true
        context.report({
          node: query.node,
          message: `This query is keyed by the text signal \`${node.callee.name}\`; use useTypedQuery (apps/web/src/lib/query-signal.ts), which never suspends the field being typed in.`,
        })
      },
      "CallExpression:exit"(node) {
        if (open.at(-1)?.node === node) open.pop()
      },
    }
  },
}

export default {
  meta: { name: "audit" },
  rules: { "typed-query": typedQuery },
}
