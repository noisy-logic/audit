/**
 * A doc's graph in the docs workspace's side pane: the open doc, what links to it and what it
 * links to, one or two links out. It follows the doc's links as they change. A click opens a node
 * in the workspace, with Ctrl or ⌘ in a new browser tab; the person's setting decides the reach it
 * starts with.
 */
import type { SideViewProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { SegmentedControl } from "@audit/kit/choice"
import { Skeleton } from "@audit/kit/skeleton"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { createQuery, GraphScope, keys, useGraph } from "./app.tsx"
import { orderTypes, typeCounts } from "./model.ts"
import { GraphView, Legend } from "./view.tsx"

/** How long the graph waits after a change of its links before it asks again. */
const LIVE_DELAY_MS = 800

const DocGraph = (props: { readonly docId: string }) => {
  const app = useGraph()
  const t = app.t
  const types = createQuery(app.context, () => ({
    queryKey: keys.types,
    queryFn: () => app.api.types(),
    staleTime: 60_000,
  }))
  const [chosenDepth, setDepth] = createSignal<number>()
  const depth = () => chosenDepth() ?? types().data?.defaults.depth
  const params = () => ({ root: props.docId, depth: String(depth() ?? 1) })
  const graph = createQuery(app.context, () => ({
    queryKey: keys.graph(params()),
    queryFn: () => app.api.graph(params()),
    enabled: depth() !== undefined,
    staleTime: 0,
  }))
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(
    app.context.onRealtime("links", (data) => {
      const id =
        typeof data === "object" && data !== null && "itemId" in data ? data.itemId : undefined
      if (typeof id !== "string") return
      if (id !== props.docId && !graph().data?.nodes.some((node) => node.id === id)) return
      clearTimeout(timer)
      timer = setTimeout(() => void graph().refetch(), LIVE_DELAY_MS)
    }),
  )
  onCleanup(() => clearTimeout(timer))
  const root = () => graph().data?.nodes.find((node) => node.id === props.docId)
  // The whole graph the doc belongs in: its project's, else the workspace's.
  const wholeGraph = () => {
    const slug = /^\/p\/([^/]+)\//.exec(root()?.href ?? "")?.[1]
    return slug === undefined ? app.context.href("/") : `/p/${slug}/x/graph/graph`
  }
  const counts = createMemo(() => {
    const data = graph().data
    return data === undefined ? new Map<string, number>() : typeCounts(data)
  })
  return (
    <div class="graph-side">
      <SegmentedControl
        label={t("reach")}
        size="sm"
        fill
        value={String(depth() ?? 1)}
        onChange={(value) => setDepth(Number(value))}
        options={[
          { value: "1", label: t("depth1") },
          { value: "2", label: t("depth2") },
        ]}
      />
      <Show
        when={graph().data}
        fallback={
          <Show when={graph().isError} fallback={<Skeleton class="graph-side-skeleton" />}>
            <div class="graph-empty" role="alert">
              <p>{t("loadFailed")}</p>
            </div>
          </Show>
        }
      >
        {(data) => (
          <>
            <GraphView
              data={data()}
              rootId={props.docId}
              label={t("graphOf", { name: root()?.title ?? "" })}
              class="graph-side-view"
            />
            <Show when={data().edges.length === 0}>
              <p class="graph-note">{t("nothingLocal")}</p>
            </Show>
            <Legend types={orderTypes(counts().keys())} counts={counts()} />
            <a
              class="graph-side-open"
              href={wholeGraph()}
              onClick={(event) => {
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return
                event.preventDefault()
                app.open(wholeGraph(), false)
              }}
            >
              {t("openGraph")}
            </a>
          </>
        )}
      </Show>
    </div>
  )
}

const SideGraph = (props: SideViewProps) => (
  <GraphScope>
    <Show when={props.docId} keyed>
      {(docId) => <DocGraph docId={docId} />}
    </Show>
  </GraphScope>
)

export default solid(SideGraph)
