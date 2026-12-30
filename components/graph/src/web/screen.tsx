/**
 * The workspace's or a project's graph: one header row with the title, the search, the filters,
 * the view (drawn or listed) and the saved layouts; below, the graph with its legend (whose
 * checkboxes choose the types) and, when the graph was cut, how much it shows and how to ask for
 * more. Everything it shows is in the address.
 */
import { SegmentedControl, Switch } from "@audit/kit/choice"
import { FilterBar, type FilterDefinition } from "@audit/kit/filter-bar"
import { PageHeader } from "@audit/kit/page"
import { Button } from "@audit/kit/button"
import { createMedia, PHONE } from "@audit/kit/media.ts"
import { Skeleton } from "@audit/kit/skeleton"
import ChevronDown from "lucide-solid/icons/chevron-down"
import ChevronUp from "lucide-solid/icons/chevron-up"
import List from "lucide-solid/icons/list"
import Waypoints from "lucide-solid/icons/waypoints"
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
  Show,
} from "solid-js"
import type { Graph } from "../graph.ts"
import { ApiError } from "./api.ts"
import { createQuery, keys, useGraph } from "./app.tsx"
import type { Placement } from "./canvas.ts"
import { LayoutMenu, placementOf } from "./layouts.tsx"
import { findNodes, linkedOnly, nodeDegrees, orderTypes, rankNodes, typeCounts } from "./model.ts"
import {
  DAY_CHOICES,
  graphParams,
  layoutFilters,
  MAX_LIMIT,
  parseGraphSearch,
  searchOfLayout,
  writeGraphSearch,
} from "./search.ts"
import { canDraw, GraphView, Legend, NodeList } from "./view.tsx"

/** How long the graph waits after a change of its links before it asks again. */
const LIVE_DELAY_MS = 1500

const remembered = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Storage blocked: the choice holds for this visit.
  }
}

export const GraphScreen = (props: {
  readonly project?: { readonly id: string; readonly slug: string } | undefined
  readonly search: URLSearchParams
  readonly go: (search: URLSearchParams) => void
}) => {
  const app = useGraph()
  const t = app.t
  const projectId = () => props.project?.id ?? null
  const search = createMemo(() => parseGraphSearch(props.search))
  /** The view shown: the address's, but a list where this browser cannot draw. */
  const view = () => (canDraw() ? search().view : "list")
  const set = (patch: Parameters<typeof writeGraphSearch>[1]) =>
    props.go(writeGraphSearch(props.search, patch))

  const types = createQuery(app.context, () => ({
    queryKey: keys.types,
    queryFn: () => app.api.types(),
    staleTime: 60_000,
  }))
  const folders = createQuery(app.context, () => ({
    queryKey: keys.folders(projectId()),
    queryFn: () => app.api.folders(projectId()),
    staleTime: 60_000,
  }))
  const params = createMemo(() => graphParams(search(), projectId(), new Date()))
  /** The types drawn: the address's, else the person's defaults. */
  const chosenTypes = () => search().types ?? types().data?.defaults.types
  const graph = createQuery(app.context, () => ({
    queryKey: keys.graph(params()),
    queryFn: () => app.api.graph(params()),
    enabled: search().types === undefined || search().types!.length > 0,
    staleTime: 30_000,
  }))

  // A change of links among the drawn nodes asks again, once things are quiet.
  let liveTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(
    app.context.onRealtime("links", (data) => {
      const id =
        typeof data === "object" && data !== null && "itemId" in data ? data.itemId : undefined
      if (typeof id !== "string" || !graph().data?.nodes.some((node) => node.id === id)) return
      clearTimeout(liveTimer)
      liveTimer = setTimeout(() => void graph().refetch(), LIVE_DELAY_MS)
    }),
  )
  onCleanup(() => clearTimeout(liveTimer))

  const layout = createQuery(app.context, () => ({
    queryKey: keys.layout(search().layout ?? ""),
    queryFn: () => app.api.layout(search().layout!),
    enabled: search().layout !== undefined,
    staleTime: 30_000,
  }))
  const placement = createMemo<Placement | undefined>(() => {
    const saved = layout().data
    return saved === undefined || search().layout === undefined ? undefined : placementOf(saved)
  })
  let drawn: (() => Placement) | undefined
  const [, setDrawnVersion] = createSignal(0)

  // Kept per person: several people may share a browser.
  const hideKey = `audit.graph.hideUnlinked.${app.context.user!.id}`
  const [hideUnlinked, setHideUnlinked] = createSignal(remembered(hideKey) === "true")
  /** What the graph route answered; `data` is what of it is shown. */
  const fetched = (): Graph | undefined => graph().data
  const data = createMemo(() => {
    const current = fetched()
    return current === undefined || !hideUnlinked() ? current : linkedOnly(current)
  })
  const degree = createMemo(() => {
    const current = data()
    return current === undefined ? new Map<string, number>() : nodeDegrees(current)
  })
  const ranked = createMemo(() => {
    const current = data()
    return current === undefined ? [] : rankNodes(current, degree())
  })
  const matches = createMemo(() => findNodes(ranked(), search().q))
  /** The match Enter went to; `null` until it is pressed for these matches. */
  const [matchIndex, setMatchIndex] = createSignal<number | null>(null)
  const [reveal, setReveal] = createSignal<{ id: string }>()
  const matchText = () => {
    if (search().q.trim() === "") return ""
    const count = matches().length
    const at = matchIndex()
    if (count === 0) return t("noMatches")
    if (at === null || view() === "list")
      return t(count === 1 ? "matchCount" : "matchesCount", { count: app.count(count) })
    return t("matchOf", { index: app.count(at + 1), count: app.count(count) })
  }
  // Typing moves nothing: Enter goes to the first match. An older match is not brought back into
  // view when the drawing is drawn again.
  createEffect(
    on(matches, () => {
      setMatchIndex(null)
      setReveal(undefined)
    }),
  )
  /** Centres and selects the next match (`1`) or the one before (`-1`). */
  const stepMatch = (by: 1 | -1) => {
    const list = matches()
    if (list.length === 0 || view() === "list") return
    const at = matchIndex()
    const index =
      at === null ? (by === 1 ? 0 : list.length - 1) : (at + by + list.length) % list.length
    setMatchIndex(index)
    setReveal({ id: list[index]!.id })
  }

  const legendTypes = createMemo(() =>
    orderTypes([...(types().data?.types ?? []), ...(data()?.nodes.map((node) => node.type) ?? [])]),
  )
  const counts = createMemo(() => {
    const current = data()
    return current === undefined ? new Map<string, number>() : typeCounts(current)
  })
  // What is drawn reads as chosen, even a type the person's defaults do not name.
  const isChosen = (type: string) =>
    (chosenTypes()?.includes(type) ?? false) || (counts().get(type) ?? 0) > 0
  const toggleType = (type: string, checked: boolean) => {
    const current = chosenTypes() ?? []
    const next = checked ? [...current, type] : current.filter((other) => other !== type)
    set({ types: orderTypes(next) })
  }

  const tagOptions = createMemo(() => {
    const tags = new Set(
      (fetched()?.nodes ?? []).filter((node) => node.type === "tag").map((node) => node.title),
    )
    const chosen = search().tag
    if (chosen !== undefined) tags.add(chosen)
    return [...tags].toSorted().map((tag) => ({ value: tag, label: `#${tag}` }))
  })
  const filters = (): ReadonlyArray<FilterDefinition> => [
    {
      id: "folder",
      label: t("folder"),
      single: true,
      options: (folders().data ?? []).map((folder) => ({ value: folder.id, label: folder.title })),
    },
    { id: "tag", label: t("tag"), single: true, options: tagOptions() },
    {
      id: "days",
      label: t("changed"),
      single: true,
      options: [
        ...DAY_CHOICES.map((days) => ({
          value: String(days),
          label: days === 365 ? t("lastYear") : t("lastDays", { count: app.count(days) }),
        })),
        ...(search().days === undefined && search().from !== undefined
          ? [{ value: "range", label: t("since", { day: search().from! }) }]
          : []),
      ],
    },
  ]
  const active = () => ({
    folder: search().folder === undefined ? [] : [search().folder!],
    tag: search().tag === undefined ? [] : [search().tag!],
    days:
      search().days !== undefined
        ? [String(search().days)]
        : search().from !== undefined
          ? ["range"]
          : [],
  })

  // On a phone the legend folds behind a button, so the graph keeps its height.
  const phone = createMedia(PHONE)
  const [legendOpen, setLegendOpen] = createSignal(false)
  const legendId = createUniqueId()
  /** A list, asked for or where this browser cannot draw: legend and count head it, in the flow. */
  const listed = () => view() === "list"
  /** How many of the matches show, when not all do, and the way to show more. */
  const shownLine = () => (
    <Show when={fetched()?.truncated === true}>
      <p class="graph-shown">
        {fetched()!.matched === undefined
          ? null
          : t(fetched()!.matched!.exact ? "shown" : "shownMore", {
              shown: app.count(fetched()!.nodes.length),
              total: app.count(fetched()!.matched!.count),
            })}
        <Show when={search().limit < MAX_LIMIT}>
          {" "}
          <Button size="sm" variant="ghost" onClick={() => set({ limit: MAX_LIMIT })}>
            {t("showMore", { count: app.count(MAX_LIMIT) })}
          </Button>
        </Show>
      </p>
    </Show>
  )
  /** The legend; on a phone behind its button, opening up over the graph or down over a list. */
  const legend = (opensUp: boolean) => (
    // An empty graph of the default types has nothing to tell apart or to choose back.
    <Show when={(fetched()?.nodes.length ?? 0) > 0 || search().types !== undefined}>
      {legendBody(opensUp)}
    </Show>
  )
  /** The switch for unlinked items, and how many show when not all do. */
  const barEnd = () => (
    <Show when={(fetched()?.nodes.length ?? 0) > 0}>
      <div class="graph-bar-end">
        <Switch
          class="graph-unlinked"
          label={t("hideUnlinked")}
          checked={hideUnlinked()}
          onChange={(hide) => {
            setHideUnlinked(hide)
            remember(hideKey, String(hide))
          }}
        />
        {shownLine()}
      </div>
    </Show>
  )
  const legendBody = (opensUp: boolean) => (
    <Show
      when={phone()}
      fallback={
        <Legend types={legendTypes()} counts={counts()} chosen={isChosen} onToggle={toggleType} />
      }
    >
      <div class="graph-legend-fold">
        <Legend
          id={legendId}
          hidden={!legendOpen()}
          types={legendTypes()}
          counts={counts()}
          chosen={isChosen}
          onToggle={toggleType}
        />
        <Button
          size="sm"
          variant="secondary"
          trailing={legendOpen() === opensUp ? ChevronDown : ChevronUp}
          aria-expanded={legendOpen()}
          aria-controls={legendId}
          onClick={() => setLegendOpen((open) => !open)}
        >
          {t("legend")}
        </Button>
      </div>
    </Show>
  )

  const title = () => t("graph")
  const label = () =>
    props.project === undefined ? t("workspaceGraph") : t("graphOf", { name: props.project.slug })
  const empty = () => {
    if (search().types !== undefined && search().types!.length === 0) return t("noTypes")
    if ((fetched()?.nodes.length ?? 0) > 0) return t("nothingLinked")
    const filtered =
      search().folder !== undefined ||
      search().tag !== undefined ||
      search().days !== undefined ||
      search().from !== undefined
    return filtered ? t("nothingFiltered") : t("nothing")
  }

  return (
    <div class="graph-screen">
      <PageHeader
        size="compact"
        phoneTitle={false}
        title={title()}
        count={
          data() === undefined
            ? undefined
            : t(data()!.nodes.length === 1 ? "nodeCount" : "nodesCount", {
                count: app.count(data()!.nodes.length),
              })
        }
        toolbar={
          // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Enter in the search inside goes to the next match
          <div
            class="graph-toolbar"
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.isComposing &&
                event.target instanceof HTMLInputElement
              ) {
                event.preventDefault()
                stepMatch(event.shiftKey ? -1 : 1)
              }
            }}
          >
            <FilterBar
              size="base"
              searchWidth="fixed"
              search={search().q}
              onSearchChange={(q) => set({ q })}
              searchLabel={t("search")}
              searchPlaceholder={t("searchPlaceholder")}
              filters={filters()}
              active={active()}
              onActiveChange={(next) => {
                const days = next["days"]?.[0]
                set({
                  folder: next["folder"]?.[0],
                  tag: next["tag"]?.[0],
                  ...(days === "range"
                    ? {}
                    : days === undefined
                      ? { days: undefined, from: undefined, to: undefined }
                      : { days: Number(days) }),
                })
              }}
            />
            <output class="graph-matches">{matchText()}</output>
          </div>
        }
        actions={
          <>
            <SegmentedControl
              label={t("view")}
              iconOnly
              value={view()}
              onChange={(chosen) => set({ view: chosen })}
              options={[
                canDraw()
                  ? { value: "graph", label: t("viewGraph"), icon: Waypoints }
                  : { value: "graph", label: t("viewGraphOff"), icon: Waypoints, disabled: true },
                { value: "list", label: t("viewList"), icon: List },
              ]}
            />
            <LayoutMenu
              projectId={projectId()}
              layoutId={search().layout}
              filters={() => layoutFilters(params())}
              placement={() => drawn?.()}
              onChoose={(chosen) =>
                props.go(
                  chosen === null
                    ? writeGraphSearch(props.search, { layout: undefined })
                    : searchOfLayout(props.search, chosen.id, chosen.filters),
                )
              }
            />
          </>
        }
      />
      <div class="graph-body">
        {/* Over a list the legend would cover its last rows: there it heads the list. */}
        <Show when={listed()}>
          <div class="graph-legend-bar">
            <Show when={!canDraw()}>
              <p class="graph-note">{t("noWebGL")}</p>
            </Show>
            {legend(false)}
            {barEnd()}
          </div>
        </Show>
        <Show
          when={!graph().isError}
          fallback={
            <div class="graph-empty" role="alert">
              <p>
                {graph().error instanceof ApiError && (graph().error as ApiError).status === 404
                  ? t("nothing")
                  : t("loadFailed")}
              </p>
              <Button onClick={() => void graph().refetch()}>{t("retry")}</Button>
            </div>
          }
        >
          <Show
            when={data() !== undefined || graph().fetchStatus === "idle"}
            fallback={<Skeleton class="graph-skeleton" />}
          >
            <Show
              when={(data()?.nodes.length ?? 0) > 0}
              fallback={<p class="graph-empty">{empty()}</p>}
            >
              <Show
                when={view() === "graph"}
                fallback={
                  <NodeList
                    data={data()!}
                    only={search().q.trim() === "" ? undefined : matches()}
                    class="graph-list-page"
                  />
                }
              >
                <GraphView
                  data={data()!}
                  label={label()}
                  placement={placement()}
                  reveal={reveal()}
                  onReady={(canvas) => {
                    drawn = canvas.placement
                    setDrawnVersion((version) => version + 1)
                  }}
                  class="graph-page-view"
                />
              </Show>
            </Show>
          </Show>
          <div class="graph-overlay">
            <Show when={!listed()}>
              {legend(true)}
              {barEnd()}
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}
