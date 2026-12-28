/**
 * A graph as the person meets it: the drawing (loaded with its first graph), its legend and the
 * same nodes as a list. The drawing is one focusable `application`: arrow keys walk along links,
 * Enter opens, Shift+F10 opens the focused node's menu, and a live region says which node has the
 * focus. Without WebGL the list stands in for it.
 */
import { ContextMenu, type MenuEntry } from "@audit/kit/menu"
import { Checkbox } from "@audit/kit/choice"
import { VirtualList } from "@audit/kit/virtual-list"
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js"
import type { Graph, GraphNode } from "../graph.ts"
import { type GraphApp, useGraph } from "./app.tsx"
import type { GraphCanvas, Placement } from "./canvas.ts"
import { describeNode, typeName, typePlural } from "./i18n.ts"
import { neighbourIds, nodeDegrees, nodeHref, rankNodes } from "./model.ts"
import { type NodeShape, nodeColor, nodeShape } from "./node-colors.ts"

/** Whether this browser draws WebGL 2; asked once. */
let webgl: boolean | undefined
export const canDraw = () =>
  (webgl ??=
    typeof document !== "undefined" &&
    document.createElement("canvas").getContext("webgl2") !== null)

// Functions, not elements: an element is one DOM node, and a second swatch of the same shape
// would take it from the first.
const SHAPE_PATHS: Readonly<Record<NodeShape, () => JSX.Element>> = {
  circle: () => <circle cx="6" cy="6" r="4.5" />,
  square: () => <rect x="1.75" y="1.75" width="8.5" height="8.5" rx="1" />,
  diamond: () => <path d="M6 0.75 11.25 6 6 11.25 0.75 6Z" />,
  triangle: () => <path d="M6 1 11.25 10.5H0.75Z" />,
}

/** A type's mark: its shape in its colour, as the drawing shows it. */
export const Swatch = (props: { readonly type: string }) => (
  <svg
    class="graph-swatch"
    viewBox="0 0 12 12"
    width="12"
    height="12"
    aria-hidden="true"
    fill={nodeColor(props.type)}
  >
    {SHAPE_PATHS[nodeShape(props.type)]()}
  </svg>
)

/**
 * Each type with its colour, shape and count, in even columns. With `onToggle`, each is also the
 * checkbox that draws or hides that type. A chosen type with nothing in the graph is left out: it
 * would take room to say nothing. An unchosen one stays, so it can be chosen again.
 */
export const Legend = (props: {
  readonly types: ReadonlyArray<string>
  readonly counts: ReadonlyMap<string, number>
  readonly chosen?: (type: string) => boolean
  readonly onToggle?: (type: string, on: boolean) => void
  readonly id?: string
  readonly hidden?: boolean
  readonly class?: string
}) => {
  const app = useGraph()
  const shown = createMemo(() =>
    props.types.filter(
      (type) =>
        (props.counts.get(type) ?? 0) > 0 ||
        (props.onToggle !== undefined && props.chosen?.(type) === false),
    ),
  )
  return (
    <ul
      id={props.id}
      hidden={props.hidden}
      aria-label={app.t("legend")}
      class={`graph-legend ${props.class ?? ""}`}
      // Four columns at most, two where narrow; never more than there are entries.
      style={{
        "--legend-columns": String(Math.max(1, Math.min(4, shown().length))),
        "--legend-columns-narrow": String(Math.max(1, Math.min(2, shown().length))),
      }}
    >
      <For each={shown()}>
        {(type) => {
          const label = () => (
            <span class="graph-legend-label">
              <Swatch type={type} />
              {typePlural(app.t, type)}
              <Show when={props.counts.get(type)}>
                {(count) => (
                  <>
                    {" "}
                    <span class="graph-legend-count">{app.count(count())}</span>
                  </>
                )}
              </Show>
            </span>
          )
          return (
            <li>
              <Show when={props.onToggle} fallback={label()}>
                {(toggle) => (
                  <Checkbox
                    class="graph-legend-choice"
                    label={label()}
                    checked={props.chosen?.(type) ?? true}
                    onChange={(checked) => toggle()(type, checked)}
                  />
                )}
              </Show>
            </li>
          )
        }}
      </For>
    </ul>
  )
}

/** "Plan, Roadmap and 3 more": a node's neighbours, the most linked first. */
const neighbourText = (app: GraphApp, near: ReadonlyArray<GraphNode>): string => {
  if (near.length === 0) return app.t("notLinked")
  const names = near
    .slice(0, 3)
    .map((node) => node.title)
    .join(", ")
  const names2 =
    near.length > 3 ? app.t("andMore", { names, count: app.count(near.length - 3) }) : names
  return app.t("linkedTo", { names: names2 })
}

/** The graph as a list: each node, its type, its links and its neighbours, most linked first. */
export const NodeList = (props: {
  readonly data: Graph
  /** Only these, when the search narrows the list. */
  readonly only?: ReadonlyArray<GraphNode> | undefined
  readonly class?: string
}) => {
  const app = useGraph()
  const degree = createMemo(() => nodeDegrees(props.data))
  const ranked = createMemo(() => rankNodes(props.data, degree()))
  const near = createMemo(() => neighbourIds(props.data))
  const rank = createMemo(() => new Map(ranked().map((node, index) => [node.id, index])))
  const byId = createMemo(() => new Map(props.data.nodes.map((node) => [node.id, node])))
  const neighboursOf = (id: string) =>
    [...(near().get(id) ?? [])]
      .flatMap((other) => byId().get(other) ?? [])
      .toSorted((a, b) => (rank().get(a.id) ?? 0) - (rank().get(b.id) ?? 0))
  const items = () => props.only ?? ranked()
  // One Tab stop, the list: the arrows, Home and End move between its rows (a row's link, or the
  // row), as in the chat's timeline. A row next to one in view is always drawn.
  const move = (event: KeyboardEvent) => {
    const steps: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 }
    if (!(event.key in steps) && event.key !== "Home" && event.key !== "End") return
    const list = event.currentTarget as HTMLElement
    const row = document.activeElement?.closest<HTMLElement>("li[data-index]")
    const last = items().length - 1
    const at = row === null || row === undefined ? -1 : Number(row.dataset["index"])
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? last
          : Math.min(last, Math.max(0, at + (steps[event.key] ?? 0)))
    event.preventDefault()
    const focus = () =>
      list.querySelector<HTMLElement>(`li[data-index="${next}"] [data-row-focus]`)?.focus()
    if (list.querySelector(`li[data-index="${next}"]`) !== null) return focus()
    // Far away (Home, End): scrolled there first, focused once drawn.
    const scroller = list.querySelector("section")
    if (scroller !== null) scroller.scrollTop = next === 0 ? 0 : scroller.scrollHeight
    requestAnimationFrame(() => requestAnimationFrame(focus))
  }
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the keys of the list inside, which is focusable
    <div class="graph-list-keys" onKeyDown={move}>
      <VirtualList
        items={items()}
        label={app.t("list")}
        estimate={52}
        class={`graph-list ${props.class ?? ""}`}
      >
        {(node) => {
          const href = nodeHref(node)
          const links = degree().get(node.id) ?? 0
          return (
            <div class="graph-row">
              <Swatch type={node.type} />
              <div class="graph-row-main">
                <Show
                  when={href}
                  fallback={
                    <span class="graph-row-title" tabIndex={-1} data-row-focus>
                      {node.title}
                    </span>
                  }
                >
                  {(target) => (
                    <a
                      class="graph-row-title"
                      href={target()}
                      tabIndex={-1}
                      data-row-focus
                      dir="auto"
                      onClick={(event) => {
                        if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0)
                          return
                        event.preventDefault()
                        app.open(target(), false)
                      }}
                    >
                      {node.title}
                    </a>
                  )}
                </Show>
                <span class="graph-row-near" dir="auto">
                  {neighbourText(app, neighboursOf(node.id))}
                </span>
              </div>
              <span class="graph-row-type">{typeName(app.t, node.type)}</span>
              <span class="graph-row-links">
                {app.t(links === 1 ? "link" : "links", { count: app.count(links) })}
              </span>
            </div>
          )
        }}
      </VirtualList>
    </div>
  )
}

export interface GraphViewProps {
  readonly data: Graph
  /** The drawing's name: "Graph of Plan", "Workspace graph". */
  readonly label: string
  readonly rootId?: string | undefined
  /** Where nodes start (a saved layout); a new one is applied at once. */
  readonly placement?: Placement | undefined
  /** A node to bring into view and focus; a new object each time it is asked. */
  readonly reveal?: { readonly id: string } | undefined
  /** The drawing is ready, with a way to read where its nodes are. */
  readonly onReady?: ((canvas: Pick<GraphCanvas, "placement">) => void) | undefined
  readonly onPinned?: (() => void) | undefined
  /** Something to show over the drawing (the legend, a count). */
  readonly children?: JSX.Element
  readonly class?: string
}

/** The drawing, or the list where this browser cannot draw. */
export const GraphView = (props: GraphViewProps) => {
  const app = useGraph()
  const keysId = createUniqueId()
  let host: HTMLDivElement | undefined
  let application: HTMLDivElement | undefined
  const [canvas, setCanvas] = createSignal<GraphCanvas>()
  const [focused, setFocused] = createSignal<string | null>(null)
  const [layout, setLayout] = createSignal<"running" | "done">("running")
  /** The layout's worker did not load: the list stands in, as without WebGL. */
  const [failed, setFailed] = createSignal(false)
  /** The node the open menu is for. */
  const [menuNode, setMenuNode] = createSignal<string | null>(null)
  const degree = createMemo(() => nodeDegrees(props.data))
  const byId = createMemo(() => new Map(props.data.nodes.map((node) => [node.id, node])))

  const open = (node: GraphNode, newTab: boolean) => {
    const href = nodeHref(node)
    if (href !== null) app.open(href, newTab)
  }

  if (canDraw()) {
    let generation = 0
    let shownPlacement: Placement | undefined
    createEffect(
      on(
        // A new theme draws again, in its colours.
        [() => props.data, app.theme, app.reducedMotion, () => props.placement] as const,
        async ([data, , reducedMotion, placement]) => {
          if (failed()) return
          const current = ++generation
          const before = canvas()
          // A new layout puts nodes where it says; anything else keeps them where they were.
          const start =
            placement !== shownPlacement ? placement : (before?.placement() ?? placement)
          shownPlacement = placement
          const keptFocus = focused()
          before?.destroy()
          setCanvas(undefined)
          // Loaded with the first graph: the drawing and the layout stay out of the rest.
          const { drawGraph } = await import("./canvas.ts")
          if (current !== generation) return
          setLayout("running")
          if (host === undefined) return
          const next = drawGraph(host, {
            data,
            rootId: props.rootId,
            reducedMotion,
            placement: start,
            onOpen: open,
            onFocus: setFocused,
            onSettled: () => setLayout("done"),
            onPinned: () => props.onPinned?.(),
            onFailed: () => {
              generation++
              canvas()?.destroy()
              setCanvas(undefined)
              setFailed(true)
            },
          })
          setCanvas(next)
          const asked = props.reveal
          if (asked !== undefined && byId().has(asked.id)) next.focus(asked.id, true)
          else if (keptFocus !== null && byId().has(keptFocus)) next.focus(keptFocus)
          props.onReady?.(next)
        },
      ),
    )
    createEffect(
      on(
        () => props.reveal,
        (reveal) => {
          if (reveal !== undefined) canvas()?.focus(reveal.id, true)
        },
      ),
    )
    onCleanup(() => {
      generation++
      canvas()?.destroy()
    })
  }

  const status = () => {
    const id = focused()
    const node = id === null ? undefined : byId().get(id)
    return node === undefined
      ? ""
      : describeNode(app.t, node, degree().get(node.id) ?? 0, app.count)
  }

  const menu = (): ReadonlyArray<MenuEntry> => {
    const id = menuNode()
    const node = id === null ? undefined : byId().get(id)
    const href = node === undefined ? null : nodeHref(node)
    if (node === undefined || href === null) return []
    return [
      { label: app.t("open"), onSelect: () => open(node, false) },
      { label: app.t("openNewTab"), onSelect: () => open(node, true) },
      {
        label: app.t("copyLink"),
        onSelect: () =>
          void navigator.clipboard.writeText(new URL(href, location.origin).href).then(
            () => app.context.toast({ title: app.t("linkCopied"), tone: "success" }),
            () => app.context.toast({ title: app.t("copyFailed"), tone: "error" }),
          ),
      },
    ]
  }

  return (
    <Show
      when={canDraw() && !failed()}
      fallback={
        <div class={`graph-fallback ${props.class ?? ""}`}>
          <p class="graph-note">{app.t(failed() ? "noLayout" : "noWebGL")}</p>
          <NodeList data={props.data} />
        </div>
      }
    >
      <div class={`graph-view ${props.class ?? ""}`}>
        <ContextMenu
          label={app.t("nodeMenu", { title: byId().get(menuNode() ?? "")?.title ?? "" })}
          entries={menu()}
          class="graph-menu-area"
          accepts={(target) => {
            // From the keyboard the menu opens on the drawing itself, for the focused node; a
            // right click lands on the canvas inside it, for the node under the pointer.
            const id = target === application ? focused() : (canvas()?.rightClicked() ?? null)
            const node = id === null ? undefined : byId().get(id)
            setMenuNode(node === undefined || nodeHref(node) === null ? null : id)
            return menuNode() !== null
          }}
        >
          {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- an application takes its keys */}
          <div
            ref={(element) => (application = element)}
            role="application"
            aria-label={props.label}
            aria-describedby={keysId}
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the drawing takes keys
            tabIndex={0}
            class="graph-canvas"
            data-node-count={props.data.nodes.length}
            data-edge-count={props.data.edges.length}
            data-focused={focused() ?? undefined}
            data-layout={layout()}
            onKeyDown={(event) => {
              if (event.altKey || event.ctrlKey || event.metaKey) return
              if (canvas()?.keyDown(event.key) === true) {
                event.preventDefault()
                event.stopPropagation()
              }
            }}
          >
            <div ref={(element) => (host = element)} class="graph-stage" />
            <Show when={layout() === "running" && app.reducedMotion()}>
              <p class="graph-arranging">{app.t("arranging")}</p>
            </Show>
          </div>
        </ContextMenu>
        <span id={keysId} class="x:sr-only">
          {app.t("keys")}
        </span>
        <output class="x:sr-only">{status()}</output>
        {props.children}
      </div>
    </Show>
  )
}
