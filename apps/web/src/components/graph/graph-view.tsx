/**
 * A graph from `GET /api/graph`, drawn by the lazily loaded `GraphCanvas`, with a legend and a
 * note when the server cut the graph at its node limit. Clicking or pressing Enter on a node opens
 * it: entities at their page, tags in the tag view.
 */
import { Trans, useLingui } from "@lingui/react/macro"
import { useRouter } from "@tanstack/react-router"
import { lazy, Suspense } from "react"
import type { Graph, GraphNode, GraphNodeType } from "@audit/domain/graph/schema"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { nodeHref } from "./node-target.ts"
import { NODE_COLORS } from "@audit/web-core/graph/node-colors"

const GraphCanvas = lazy(() => import("./graph-canvas.tsx"))

export interface GraphViewProps {
  readonly data: Graph
  readonly rootId?: string
  readonly label: string
  /** Tailwind height of the drawing area. */
  readonly className?: string
  /** Fill the parent edge to edge, with the legend over the drawing (the graph view page). */
  readonly fill?: boolean
}

export function GraphView({
  data,
  rootId,
  label,
  className = "h-96",
  fill = false,
}: GraphViewProps) {
  const { t } = useLingui()
  const router = useRouter()
  const typeLabel: Record<GraphNodeType, string> = {
    doc: t`Docs`,
    task: t`Tasks`,
    event: t`Events`,
    user: t`People`,
    channel: t`Channels`,
    file: t`Files`,
    tag: t`Tags`,
  }
  const counts = new Map<GraphNodeType, number>()
  for (const node of data.nodes) counts.set(node.type, (counts.get(node.type) ?? 0) + 1)
  const open = (node: GraphNode) => {
    const href = nodeHref(node)
    if (href !== undefined) router.history.push(href)
  }

  return (
    <div className={fill ? "relative h-full" : "space-y-2"}>
      <div
        className={
          fill
            ? "absolute inset-0 overflow-hidden bg-recessed"
            : `${className} overflow-hidden rounded-md border bg-recessed`
        }
      >
        <Suspense fallback={<Skeleton className="h-full w-full" />}>
          <GraphCanvas
            data={data}
            label={label}
            onOpen={open}
            {...(rootId === undefined ? {} : { rootId })}
          />
        </Suspense>
      </div>
      {/* Over the drawing, the legend and the cut note share one row that wraps on a phone, so
          neither covers the other. */}
      <div
        className={
          fill
            ? "pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-end justify-between gap-2"
            : "space-y-2"
        }
      >
        <ul
          aria-label={t`Legend`}
          className={`flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg-muted ${
            fill ? "rounded-md bg-surface px-2 py-1 shadow-xs ring-1 ring-line" : ""
          }`}
        >
          {[...counts].map(([type, count]) => (
            <li key={type} className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className="inline-block size-2.5 rounded-full"
                style={{ backgroundColor: NODE_COLORS[type] }}
              />
              {typeLabel[type]} {count}
            </li>
          ))}
        </ul>
        {data.truncated && (
          <output
            className={`block text-xs text-fg-muted ${fill ? "rounded-md bg-surface px-2 py-1 shadow-xs ring-1 ring-line" : ""}`}
          >
            <Trans>
              Showing the first {data.nodes.length} nodes. Narrow the filters to see the rest.
            </Trans>
          </output>
        )}
      </div>
    </div>
  )
}
