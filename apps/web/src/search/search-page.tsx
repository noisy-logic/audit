import type { ComponentSearchGroup } from "@audit/domain/components/schema"
import type { SearchHit } from "@audit/domain/search/schema"
import { displayTaskRef, shortTaskRef } from "@audit/domain/projects/refs"
import { EmptyState } from "@audit/kit/empty"
import { PageHeader } from "@audit/kit/page"
import { cx, page } from "@audit/kit/recipes.ts"
import { membersQuery, projectsQuery } from "@audit/web-core/queries"
import {
  asksSomething,
  componentSearchQuery,
  type SearchAddress,
  searchPagesQuery,
  searchQueryOf,
} from "@audit/web-core/search-page"
import { t } from "@lingui/core/macro"
import { useInfiniteQuery, useQuery } from "@tanstack/solid-query"
import { useRouter } from "@tanstack/solid-router"
import SearchIcon from "lucide-solid/icons/search"
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js"
import { useTypedQuery } from "../lib/query-signal.ts"
import { hasScreen, searchableTypes } from "../shell/nav.ts"
import { usePageTitle } from "../shell/page-title.ts"
import { typeLabelOne } from "./search-labels.ts"
import { SearchFilters } from "./search-filters.tsx"
import { SearchResults } from "./search-results.tsx"

/** How long typing pauses before the address, and with it the search, follows. */
const TYPING_MS = 300

/** The first word of the query names a project (`engineering/…`, `engineering#…`). */
const NAMED_PROJECT = /^([^\s/#]+)[/#]/

/**
 * Search across the workspace: one ranked list of what the person may see, narrowed by type,
 * project, person and time, a page at a time, then what installed components find, each under its
 * own title. `engineering/` or `engineering#` first searches that project only. ↓ from the field
 * goes to the results; ↑ and ↓ move between them.
 */
export const SearchPage = (props: {
  address: () => SearchAddress
  setAddress: (next: SearchAddress, replace?: boolean) => void
}) => {
  const router = useRouter()
  const searchable = searchableTypes(router.routeTree)
  const projects = useQuery(() => projectsQuery)
  const members = useQuery(() => membersQuery)
  const query = createMemo(() => searchQueryOf(props.address(), searchable))
  const results = useInfiniteQuery(() => ({
    ...searchPagesQuery(query()),
    enabled: asksSomething(props.address()),
  }))
  const components = useTypedQuery(() => ({
    ...componentSearchQuery(props.address().q ?? ""),
    enabled: props.address().q !== undefined,
  }))

  usePageTitle(() =>
    props.address().q === undefined ? t`Search` : `${props.address().q} · ${t`Search`}`,
  )

  // What is typed shows at once; the address follows once typing pauses.
  const [typed, setTyped] = createSignal(props.address().q ?? "")
  createEffect(
    on(
      () => props.address().q,
      (q) => q !== typed().trim() && setTyped(q ?? ""),
      { defer: true },
    ),
  )
  let timer: number | undefined
  const type = (next: string) => {
    setTyped(next)
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      const q = next.trim()
      props.setAddress({ ...props.address(), q: q === "" ? undefined : q }, true)
    }, TYPING_MS)
  }
  onCleanup(() => window.clearTimeout(timer))

  const visible = () => (projects.data ?? []).filter((project) => !project.metadataOnly)
  /** The project the words name first, searched alone. */
  const named = () => {
    const slug = NAMED_PROJECT.exec(props.address().q ?? "")?.[1]?.toLowerCase()
    return slug === undefined ? undefined : visible().find((project) => project.slug === slug)
  }

  const hits = createMemo((): ReadonlyArray<SearchHit> =>
    (results.data?.pages ?? [])
      .flatMap((result) => result.hits)
      .filter((hit) => hasScreen(router, hit.url)),
  )
  const groups = (): ReadonlyArray<ComponentSearchGroup> =>
    (components.data ?? []).filter((group) => group.hits.length > 0)

  /** What and where a hit is: its type, its project, a task's number. */
  const hintOf = (hit: SearchHit) => {
    const task = /^\/p\/([^/]+)\/t\/(\d+)/.exec(hit.url)
    const project =
      hit.projectId === null ? undefined : visible().find((one) => one.id === hit.projectId)
    // The project is named once: by its name before "#36", or in the ref when only that is known.
    const ref =
      task === null
        ? undefined
        : project?.name
          ? shortTaskRef(Number(task[2]))
          : displayTaskRef(decodeURIComponent(task[1]!), Number(task[2]))
    return [typeLabelOne(hit.type), project?.name, ref].filter(Boolean).join(" · ")
  }

  // ↓ from the field to the first result; ↑ and ↓ between results; ↑ from the first back up.
  const onKeyDown = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    const target = event.target
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>("a[data-hit]")]
    if (target instanceof HTMLInputElement && target.type === "search") {
      if (event.key !== "ArrowDown" || all.length === 0) return
      event.preventDefault()
      all[0]?.focus()
      return
    }
    if (!(target instanceof HTMLElement) || !target.hasAttribute("data-hit")) return
    event.preventDefault()
    const at = all.indexOf(target)
    const next = all[at + (event.key === "ArrowDown" ? 1 : -1)]
    if (next !== undefined) next.focus()
    else if (event.key === "ArrowUp")
      event.currentTarget.querySelector<HTMLInputElement>("input[type=search]")?.focus()
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the arrow keys of the field and the results it holds
    <div class={cx(page.frame, page.directory, "flex flex-col gap-6")} onKeyDown={onKeyDown}>
      <PageHeader title={t`Search`} />
      <SearchFilters
        address={props.address()}
        setAddress={props.setAddress}
        typed={typed()}
        onType={type}
        searchable={searchable}
        projects={visible()}
        members={members.data ?? []}
        named={named()}
      />
      <Show
        when={asksSomething(props.address())}
        fallback={
          <EmptyState
            icon={SearchIcon}
            title={t`Search the workspace`}
            description={t`Type a few words. Start with a project's address to search only it: engineering/ for its docs and more, engineering#34 for a task.`}
          />
        }
      >
        <SearchResults state={results} hits={hits()} hintOf={hintOf} groups={groups()} />
      </Show>
    </div>
  )
}
