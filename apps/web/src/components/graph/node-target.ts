import type { GraphNode } from "@audit/domain/graph/schema"
import { entityHref } from "@audit/web-core/entity-links"
import type { EntityTarget } from "../actions/types.ts"

/** Where a node opens: entities at their page, tags in the tag view; `undefined` without a page. */
export const nodeHref = (node: GraphNode): string | undefined =>
  node.type === "tag"
    ? `/tags?tag=${encodeURIComponent(node.title)}`
    : node.ref === undefined
      ? undefined
      : entityHref(node.ref)

/** What a node's menu (Open, Copy link, Copy key) acts on; `null` for a node without a page. */
export const nodeMenuTarget = (node: GraphNode): EntityTarget | null => {
  const href = nodeHref(node)
  if (href === undefined) return null
  return node.ref === undefined ? { kind: "link", href } : { kind: "entity", ref: node.ref }
}
