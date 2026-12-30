import type { EntityType } from "@audit/domain/entity"
import type { ProjectId } from "@audit/domain/ids"
import { displayTaskRef } from "@audit/domain/projects/refs"
import type { Icon } from "@audit/kit/button"
import { projectSlugFromPath } from "@audit/web-core/navigation"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { CommandPalette, type CommandGroup, type CommandItem } from "@audit/kit/command"
import {
  exactFirst,
  matchesQuery,
  openProjectFirst,
  preferredRow,
  SEARCH_DELAY_MS,
} from "@audit/web-core/palette/match"
import { setCommandPaletteOpen } from "@audit/web-core/palette/store"
import type { SearchHit } from "@audit/domain/search/schema"
import { quickFindQuery, searchResultsQuery } from "@audit/web-core/search"
import { componentSearchQuery } from "@audit/web-core/search-page"
import { componentHref, localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { sharesName } from "@audit/web-core/projects/names"
import { t } from "@lingui/core/macro"
import { useLocation, useNavigate, useRouter } from "@tanstack/solid-router"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Puzzle from "lucide-solid/icons/puzzle"
import History from "lucide-solid/icons/rotate-ccw-clock"
import Search from "lucide-solid/icons/search"
import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import { useTypedQuery } from "../lib/query-signal.ts"
import { createRegistry, usePaletteOpen } from "../lib/reactive.ts"
import { typeIcon, typeLabel, typeLabelOne } from "../search/search-labels.ts"
import { hasScreen, searchableTypes } from "./nav.ts"

/** Commands the open page offers in the palette ("Create task" on a board). */
const pageSources = createRegistry<Accessor<ReadonlyArray<CommandItem>>>()

/** Adds the page's commands to the palette for as long as the page is open. */
export const usePaletteCommands = (commands: Accessor<ReadonlyArray<CommandItem>>) =>
  pageSources.add(commands)

const HIT = "hit:"

/** Results shown of each kind; the rest are on the search page. */
const PER_KIND = 5

/** Commands offered only once searched for: too rare, or too final, to sit in the first view. */
const SEARCHED_ONLY: ReadonlySet<string> = new Set(["sign-out", "sidebar"])

export interface PaletteProps {
  /** Workspace commands: new project, theme, shortcuts, sign out. */
  readonly commands: Accessor<ReadonlyArray<CommandItem>>
  /** Places of the navigation registry that have a page. */
  readonly places: Accessor<ReadonlyArray<CommandItem>>
  readonly projects: Accessor<ReadonlyArray<ProjectSummary>>
}

/**
 * The command palette (Ctrl/⌘K, `/`): the page's and the workspace's commands, the places to go
 * and the projects, filtered by the words typed, then what the search finds. With nothing typed
 * it lists the items opened recently. Results that have no page in this interface yet are left out.
 */
export const Palette = (props: PaletteProps) => {
  const open = usePaletteOpen()
  const router = useRouter()
  const location = useLocation()
  const navigate = useNavigate()
  const [query, setQuery] = createSignal("")
  const [searched, setSearched] = createSignal("")
  let timer: number | undefined
  const type = (next: string) => {
    setQuery(next)
    window.clearTimeout(timer)
    timer = window.setTimeout(() => setSearched(next.trim()), SEARCH_DELAY_MS)
  }
  onCleanup(() => window.clearTimeout(timer))
  // The browser's (or a phone's) Back closes the open palette instead of moving the page behind it.
  createEffect(() => {
    if (!open()) return
    onCleanup(
      router.history.block({
        blockerFn: ({ action }) => {
          if (action !== "BACK") return false
          setCommandPaletteOpen(false)
          return true
        },
        enableBeforeUnload: false,
      }),
    )
  })

  // With nothing typed the server answers with the recent items. Typed, it is asked only for the
  // types this interface has a page for, so its limit is not spent on results that would be
  // left out (a calendar event, a doc).
  const searchable = searchableTypes(router.routeTree)
  const findsTasks = searchable.includes("task")
  const otherTypes = searchable.filter((kind) => kind !== "task").join(",")
  /** The project whose pages are open: its hits come first, and `#34` is one of its tasks. */
  const openProject = () => {
    const slug = projectSlugFromPath(location().pathname)
    return slug === undefined
      ? undefined
      : props.projects().find((project) => project.slug === slug)
  }
  const recents = useTypedQuery(() => ({
    ...quickFindQuery(""),
    enabled: open() && searched() === "",
  }))
  const typed = () => open() && searched() !== ""
  /** `#34` is a task of the open project; `engineering#34` and `engineering/…` name theirs. */
  const taskRef = () => searched().startsWith("#")
  const searchFor = (kinds: string, limit: number, projectId: ProjectId | undefined) => ({
    ...searchResultsQuery({
      q: searched(),
      ...(projectId === undefined ? {} : { projectId }),
      types: kinds,
      limit,
    }),
    staleTime: 15_000,
  })
  // Tasks are asked for on their own: among every kind they lose their places to long docs. One
  // more than shown says there are more.
  const tasks = useTypedQuery(() => ({
    ...searchFor("task", PER_KIND + 1, taskRef() ? openProject()?.id : undefined),
    enabled: typed() && findsTasks,
  }))
  // The open project's tasks come first among them.
  const ownTasks = useTypedQuery(() => ({
    ...searchFor("task", PER_KIND + 1, openProject()?.id),
    enabled: typed() && findsTasks && !taskRef() && openProject() !== undefined,
  }))
  const others = useTypedQuery(() => ({
    ...searchFor(otherTypes, 20, undefined),
    enabled: typed() && otherTypes !== "" && !taskRef(),
  }))
  // What installed components find, a group each after the workspace's own results, as the
  // search page lists them.
  const fromComponents = useTypedQuery(() => ({
    ...componentSearchQuery(searched()),
    enabled: open() && searched() !== "",
  }))
  const shown = (hits: ReadonlyArray<SearchHit> | undefined) =>
    (hits ?? []).filter((hit) => hasScreen(router, hit.url))
  const searching = () =>
    searched() === ""
      ? recents.isFetching
      : tasks.isFetching || ownTasks.isFetching || others.isFetching
  /** What the words found, by kind: tasks first (the open project's before the rest), then the others as ranked. */
  const foundByKind = createMemo(() => {
    const byKind = new Map<string, Array<SearchHit>>()
    const seen = new Set<string>()
    const own = shown(ownTasks.data?.hits)
    for (const hit of [...own, ...shown(tasks.data?.hits), ...shown(others.data?.hits)]) {
      if (seen.has(hit.entityId)) continue
      seen.add(hit.entityId)
      byKind.set(hit.type, [...(byKind.get(hit.type) ?? []), hit])
    }
    return [...byKind].map(([kind, hits]) => ({
      kind,
      hits: kind === "task" ? hits : openProjectFirst(hits, openProject()?.id),
    }))
  })
  const projectName = (hit: SearchHit) =>
    props.projects().find((project) => project.id === hit.projectId)?.name
  /**
   * A task reads as its number and project ("#24 · Engineering"; its full ref when the project's
   * name is not known), anything else as its type and project ("Channel · Engineering"): a row
   * says what it is wherever it ranks, best match included.
   */
  const hintOf = (hit: SearchHit) => {
    const project = projectName(hit)
    const task = /^\/p\/([^/]+)\/t\/(\d+)/.exec(hit.url)
    const lead =
      task === null
        ? typeLabelOne(hit.type)
        : displayTaskRef(
            project === undefined ? decodeURIComponent(task[1]!) : null,
            Number(task[2]),
          )
    return [lead, project].filter(Boolean).join(" · ") || undefined
  }

  const local = createMemo(() => {
    const words = query()
    const shared = sharesName(props.projects())
    const projectItems: ReadonlyArray<CommandItem> = props.projects().map((project) => ({
      id: `project:${project.id}`,
      label: project.name!,
      icon: FolderKanban,
      // Two projects of one name differ by their address.
      hint: shared(project) ? `/p/${project.slug!}` : t`Project`,
      keywords: project.slug === null ? [] : [project.slug],
      onSelect: () => void navigate({ href: `/p/${project.slug!}/board` }),
    }))
    // `engineering/` or `engineering#` names a project before its tasks: the project comes first.
    const named = /^([^\s/#]+)[/#]$/.exec(words.trim().toLowerCase())?.[1]
    const namedItem = projectItems.find((_, index) => props.projects()[index]?.slug === named)
    const keep = (item: CommandItem) =>
      item !== namedItem && matchesQuery([item.label, ...(item.keywords ?? [])], words)
    // One command per id: a page part drawn twice (a top bar's wide and narrow copies) offers its
    // commands once, so no two options share an id.
    const seen = new Set<string>()
    return {
      /** What the page offers (inside a project: that project's actions). */
      page: pageSources
        .items()
        .flatMap((source) => source())
        .filter((item) => {
          if (seen.has(item.id)) return false
          seen.add(item.id)
          return keep(item)
        }),
      commands: props.commands().filter(keep),
      places: [
        ...(namedItem === undefined ? [] : [namedItem]),
        ...[...props.places(), ...projectItems].filter(keep),
      ],
    }
  })

  const hitItem = (hit: SearchHit, icon: Icon): CommandItem => ({
    id: `${HIT}${hit.entityId}`,
    label: hit.title,
    hint: hintOf(hit),
    icon,
    onSelect: () => void navigate({ href: hit.url }),
  })
  const recentItems = createMemo((): ReadonlyArray<CommandItem> =>
    shown(recents.data)
      .slice(0, 5)
      .map((hit) => hitItem(hit, History)),
  )
  /** A group for each kind found, a few of each; the rest of a kind on the search page. */
  const kindGroups = createMemo((): ReadonlyArray<CommandGroup> =>
    foundByKind().map(({ kind, hits }) => {
      const q = searched()
      const items = hits.slice(0, PER_KIND).map((hit) => hitItem(hit, typeIcon(kind)))
      return {
        label: typeLabel(kind as EntityType),
        items:
          hits.length > PER_KIND && hasScreen(router, "/search")
            ? [
                ...items,
                {
                  id: `${HIT}more:${kind}`,
                  label: t`More ${typeLabel(kind as EntityType).toLocaleLowerCase()}`,
                  icon: Search,
                  onSelect: () => void navigate({ to: "/search", search: { q, types: [kind] } }),
                },
              ]
            : items,
      }
    }),
  )

  // With nothing typed: the page's own actions first (in a project, "Create task"), what was
  // opened lately, the places, a few workspace commands (rare ones such as signing out wait to be
  // searched for). Typed: what is named exactly as typed, of any kind; then commands, places, and
  // what the search found.
  const componentGroups = createMemo((): ReadonlyArray<CommandGroup> =>
    searched() === "" || searched() !== query().trim()
      ? []
      : (fromComponents.data ?? []).map((group) => ({
          label: localized(group.title, i18n.locale),
          items: group.hits.map((hit) => ({
            id: `${HIT}${group.componentId}:${hit.id}`,
            label: hit.title,
            hint: localized(group.title, i18n.locale),
            icon: Puzzle,
            onSelect: () => void navigate({ href: componentHref(group.componentId, hit.path) }),
          })),
        })),
  )
  /** Everything the words find, on the search page with its filters and further pages. */
  const searchPage = (): ReadonlyArray<CommandItem> => {
    // Read now: choosing the row closes the palette, which empties `searched` before `onSelect`.
    const q = searched()
    return q === "" || !hasScreen(router, "/search")
      ? []
      : [
          {
            // Ranked as a result: Enter waits for the results before it, as for any other.
            id: `${HIT}search-page`,
            label: t`Search everything for “${q}”`,
            icon: Search,
            onSelect: () => void navigate({ to: "/search", search: { q } }),
          },
        ]
  }

  const groups = createMemo((): ReadonlyArray<CommandGroup> =>
    query().trim() === ""
      ? [
          { label: t`Actions`, items: local().page },
          { label: t`Recent`, items: recentItems() },
          { label: t`Go to`, items: local().places.slice(0, 6) },
          {
            label: t`Commands`,
            items: local()
              .commands.filter((item) => !SEARCHED_ONLY.has(item.id))
              .slice(0, 3),
          },
        ]
      : exactFirst(
          [
            { label: t`Commands`, items: [...local().page, ...local().commands] },
            { label: t`Go to`, items: local().places },
            ...(searched() === query().trim() ? kindGroups() : []),
            ...componentGroups(),
            { label: t`Search`, items: searched() === query().trim() ? searchPage() : [] },
          ],
          query(),
          t`Best match`,
        ),
  )

  return (
    <CommandPalette
      open={open()}
      onOpenChange={(next) => {
        setCommandPaletteOpen(next)
        if (!next) {
          setQuery("")
          setSearched("")
        }
      }}
      label={t`Search or run a command`}
      placeholder={t`Search or run a command…`}
      query={query()}
      onQueryChange={type}
      groups={groups()}
      filter={false}
      busy={
        query().trim() !== "" &&
        (searched() !== query().trim() || searching() || fromComponents.isFetching)
      }
      // A command named exactly, else the first row: what Enter runs is the row on top.
      preferred={preferredRow(
        query(),
        [...local().page, ...local().commands, ...local().places].map((item) => ({
          value: item.id,
          label: item.label,
        })),
        groups().find((group) => group.items.length > 0)?.items[0]?.id,
      )}
    />
  )
}
