/**
 * The graph after the upgrade: on in the workspace v2.1.0 set up, and drawing, for its owner, every
 * link v2.1.0 kept between items a graph shows (docs, tasks and events, and the people, channels
 * and files they name). Where a task or a project's doc opens names its project by its slug.
 */
import { isSlug } from "../../packages/domain/src/projects/slug.ts"
import type { Session } from "./client.ts"

interface GraphAnswer {
  readonly nodes: ReadonlyArray<{
    readonly id: string
    readonly type: string
    readonly title: string
    readonly href?: string | null
    readonly projectId?: string | null
  }>
  readonly edges: ReadonlyArray<{
    readonly source: string
    readonly target: string
    readonly kind: string
  }>
  readonly truncated: boolean
}

/** Sources a workspace's graph starts from, and the targets it draws beside them. */
const SOURCES = ["doc", "task", "event"]
const TARGETS = [...SOURCES, "user", "channel", "file"]

/** `links` as v2.1.0 listed them: `<type> <title> -<kind>-> <type> <title>`. */
export const checkGraph = async (owner: Session, links: ReadonlyArray<string>) => {
  const reply = await owner.send(
    "GET",
    `/api/components/graph/graph?types=${TARGETS.join(",")}&limit=5000`,
  )
  if (reply.status !== 200) return [`the graph answered ${reply.status}`]
  const graph = reply.body as GraphAnswer
  if (graph.truncated) return ["the fixture's graph was cut"]
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const drawn = new Set(
    graph.edges.flatMap((edge) => {
      const source = byId.get(edge.source)
      const target = byId.get(edge.target)
      return source === undefined || target === undefined
        ? []
        : [`${source.type} ${source.title} -${edge.kind}-> ${target.type} ${target.title}`]
    }),
  )
  const shown = links.filter((link) => {
    const match = /^(\S+) .* -\S+-> (\S+) /.exec(link)
    return match !== null && SOURCES.includes(match[1] ?? "") && TARGETS.includes(match[2] ?? "")
  })
  if (shown.length === 0) return ["the fixture has no link a graph shows"]
  // The owner may see every project, so each task and project doc opens at its project's slug.
  const unnamed = graph.nodes.filter((node) => {
    if (node.projectId === null || node.projectId === undefined) return false
    if (node.type !== "task" && node.type !== "doc") return false
    const slug = /^\/p\/([^/]+)\/(t|docs)\//.exec(node.href ?? "")?.[1]
    return slug === undefined || !isSlug(decodeURIComponent(slug))
  })
  if (graph.nodes.every((node) => node.type !== "task")) return ["the fixture's graph has no task"]
  return [
    ...shown.filter((link) => !drawn.has(link)).map((link) => `not drawn: ${link}`),
    ...unnamed.map((node) => `${node.type} ${node.title} opens at ${node.href} without its slug`),
  ]
}
