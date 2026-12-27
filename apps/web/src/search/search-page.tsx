import type { EntityType } from "@audit/domain/entity"
import type { ComponentSearchGroup } from "@audit/domain/components/schema"
import type { SearchHit } from "@audit/domain/search/schema"
import { displayTaskRef } from "@audit/domain/projects/refs"
import type { Icon } from "@audit/kit/button"
import { Button } from "@audit/kit/button"
import { DateRangeField, readerLocale } from "@audit/kit/date"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { FilterBar, type ActiveFilters } from "@audit/kit/filter-bar"
import { PageHeader } from "@audit/kit/page"
import { cx, layer, page } from "@audit/kit/recipes.ts"
import { Skeleton } from "@audit/kit/skeleton"
import { componentHref, localized } from "@audit/web-core/extensions/text"
import { formatShortDay } from "@audit/web-core/format"
import { i18n } from "@audit/web-core/i18n"
import { membersQuery, projectsQuery } from "@audit/web-core/queries"
import { snippetParts } from "@audit/web-core/search"
import {
  asksSomething,
  componentSearchQuery,
  type SearchAddress,
  searchPagesQuery,
  searchQueryOf,
  type SearchTime,
} from "@audit/web-core/search-page"
import { plural, t } from "@lingui/core/macro"
import { useInfiniteQuery, useQuery } from "@tanstack/solid-query"
import { useRouter } from "@tanstack/solid-router"
import CircleCheck from "lucide-solid/icons/circle-check"
import FileText from "lucide-solid/icons/file-text"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Hash from "lucide-solid/icons/hash"
import MessageSquare from "lucide-solid/icons/message-square"
import Puzzle from "lucide-solid/icons/puzzle"
import SearchIcon from "lucide-solid/icons/search"
import User from "lucide-solid/icons/user"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { useTypedQuery } from "../lib/query-signal.ts"
import { hasScreen, searchableTypes } from "../shell/nav.ts"
import { usePageTitle } from "../shell/page-title.ts"

/** How long typing pauses before the address, and with it the search, follows. */
const TYPING_MS = 300

const TYPE_ICONS: Readonly<Record<string, Icon>> = {
  task: CircleCheck,
  comment: CircleCheck,
  project: FolderKanban,
  board: FolderKanban,
  doc: FileText,
  folder: FileText,
  file: FileText,
  channel: Hash,
  message: MessageSquare,
  user: User,
}

/** A type as the filter lists it, in the plural. */
const typeLabel = (type: EntityType): string => {
  const labels: Readonly<Record<string, string>> = {
    task: t`Tasks`,
    comment: t`Comments`,
    project: t`Projects`,
    board: t`Boards`,
    doc: t`Docs`,
    folder: t`Folders`,
    file: t`Files`,
    channel: t`Channels`,
    message: t`Messages`,
    user: t`People`,
    team: t`Teams`,
    space: t`Spaces`,
  }
  return labels[type] ?? type
}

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
  const projectOf = (id: string | null) =>
    id === null ? undefined : visible().find((project) => project.id === id)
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

  const active = (): ActiveFilters => {
    const address = props.address()
    return {
      type: address.types ?? [],
      project: address.project === undefined ? [] : [address.project],
      person: address.person === undefined ? [] : [address.person],
      time: address.time === undefined ? [] : [address.time],
      mentions: address.mentions === true ? ["yes"] : [],
    }
  }
  const setActive = (next: ActiveFilters) => {
    const time = next["time"]?.[0] as SearchTime | undefined
    const { from, to, ...rest } = props.address()
    props.setAddress({
      ...rest,
      types: next["type"]?.length ? next["type"] : undefined,
      project: next["project"]?.[0] as SearchAddress["project"],
      person: next["person"]?.[0] as SearchAddress["person"],
      time,
      ...(time === "custom" ? { from, to } : {}),
      mentions: next["mentions"]?.length ? true : undefined,
    })
  }

  const hintOf = (hit: SearchHit) => {
    const task = /^\/p\/([^/]+)\/t\/(\d+)/.exec(hit.url)
    const ref =
      task === null ? undefined : displayTaskRef(decodeURIComponent(task[1]!), Number(task[2]))
    return [typeLabelOne(hit.type), ref, projectOf(hit.projectId)?.name].filter(Boolean).join(" · ")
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
      document.querySelector<HTMLInputElement>("#main input[type=search]")?.focus()
  }

  const timeOptions = () => [
    { value: "day", label: t`Today` },
    { value: "week", label: t`Past week` },
    { value: "month", label: t`Past month` },
    { value: "year", label: t`Past year` },
    { value: "custom", label: t`Custom range` },
  ]

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the arrow keys of the field and the results it holds
    <div class={cx(page.frame, page.directory, "flex flex-col gap-6")} onKeyDown={onKeyDown}>
      <PageHeader title={t`Search`} />
      <section class={layer.tray} aria-label={t`Search filters`}>
        <div class="flex flex-col gap-3 px-3 py-2.5">
          <FilterBar
            size="base"
            searchWidth="grow"
            search={typed()}
            onSearchChange={type}
            searchLabel={t`Search`}
            searchPlaceholder={t`Search tasks, projects and more…`}
            filters={[
              {
                id: "type",
                label: t`Type`,
                options: searchable.map((value) => ({ value, label: typeLabel(value) })),
              },
              {
                id: "project",
                label: t`Project`,
                single: true,
                options: visible().map((project) => ({ value: project.id, label: project.name! })),
              },
              {
                id: "person",
                label: t`Person`,
                single: true,
                options: (members.data ?? []).map((member) => ({
                  value: member.userId,
                  label: member.displayName,
                })),
              },
              { id: "time", label: t`Updated`, single: true, options: timeOptions() },
              {
                id: "mentions",
                label: t`Mentions`,
                options: [{ value: "yes", label: t`Mentions me` }],
              },
            ]}
            active={active()}
            onActiveChange={setActive}
          />
          <Show when={props.address().time === "custom"}>
            <DateRangeField
              label={t`Updated between`}
              locale={readerLocale(i18n.locale)}
              value={{ start: props.address().from ?? "", end: props.address().to ?? "" }}
              orderError={t`The end comes before the start.`}
              onChange={(range) =>
                props.setAddress(
                  {
                    ...props.address(),
                    from: range.start === "" ? undefined : range.start,
                    to: range.end === "" ? undefined : range.end,
                  },
                  true,
                )
              }
            />
          </Show>
          <Show when={named()}>
            {(project) => (
              <p class="text-sm text-fg-subtle" aria-live="polite">
                {t`Only in`} <bdi class="font-medium text-fg">{project().name}</bdi>
              </p>
            )}
          </Show>
        </div>
      </section>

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
        <section aria-label={t`Results`} class="flex flex-col gap-3">
          <Show
            when={!results.isError}
            fallback={
              <ErrorState
                title={t`The search could not run`}
                description={t`Check your connection and try again.`}
                onRetry={() => void results.refetch()}
              />
            }
          >
            <Show
              when={!results.isPending}
              fallback={
                <div class="flex flex-col gap-4" aria-busy="true">
                  <For each={[0, 1, 2, 3]}>{() => <Skeleton class="h-12" />}</For>
                </div>
              }
            >
              <Show
                when={hits().length > 0 || groups().length > 0 || results.hasNextPage}
                fallback={
                  <EmptyState
                    icon={SearchIcon}
                    title={t`No results`}
                    description={t`Try other words, or fewer filters.`}
                  />
                }
              >
                <Show when={hits().length > 0}>
                  <ol class="flex flex-col">
                    <For each={hits()}>{(hit) => <HitRow hit={hit} hint={hintOf(hit)} />}</For>
                  </ol>
                </Show>
                <Show when={results.hasNextPage}>
                  <div class="flex items-center justify-center gap-3">
                    <Button
                      size="sm"
                      loading={results.isFetchingNextPage}
                      onClick={() => void results.fetchNextPage()}
                    >
                      {hits().length === 0 ? t`Search further` : t`Show more results`}
                    </Button>
                  </div>
                </Show>
                <p class="sr-only" aria-live="polite">
                  {plural(hits().length, { one: "# result", other: "# results" })}
                </p>
              </Show>
            </Show>
          </Show>
          <For each={groups()}>
            {(group) => {
              const title = () => localized(group.title, i18n.locale)
              return (
                <section aria-label={title()} class="flex flex-col gap-1 pt-4">
                  <h2 class="flex items-center gap-2 text-base font-medium text-fg-subtle">
                    <Puzzle size={16} aria-hidden="true" />
                    {title()}
                  </h2>
                  <ol class="flex flex-col">
                    <For each={group.hits}>
                      {(hit) => (
                        <HitRow
                          hit={{
                            title: hit.title,
                            snippet: hit.snippet,
                            url: componentHref(group.componentId, hit.path),
                            updatedAt: hit.updatedAt,
                            type: "component",
                          }}
                          hint={title()}
                        />
                      )}
                    </For>
                  </ol>
                </section>
              )
            }}
          </For>
        </section>
      </Show>
    </div>
  )
}

/** A hit's type in the singular, before its project. */
const typeLabelOne = (type: string): string =>
  ({
    task: t`Task`,
    comment: t`Comment`,
    project: t`Project`,
    board: t`Board`,
    doc: t`Doc`,
    folder: t`Folder`,
    file: t`File`,
    channel: t`Channel`,
    message: t`Message`,
    user: t`Person`,
    team: t`Team`,
  })[type] ?? ""

const HitRow = (props: {
  hit: Pick<SearchHit, "title" | "snippet" | "url" | "updatedAt"> & { type: string }
  hint: string
}) => {
  const Glyph = TYPE_ICONS[props.hit.type] ?? Puzzle
  return (
    <li class="flex items-start gap-3 border-b border-hairline py-2.5">
      <Glyph size={16} aria-hidden="true" class="mt-1 shrink-0 text-fg-subtle" />
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <span class="flex min-w-0 items-baseline gap-3">
          <a
            data-hit=""
            href={props.hit.url}
            dir="auto"
            class="min-w-0 truncate rounded-sm text-base font-medium text-fg-strong underline-offset-2 hover:underline"
          >
            {props.hit.title}
          </a>
          <time
            class="ms-auto shrink-0 text-sm text-fg-subtle tabular-nums"
            datetime={props.hit.updatedAt.toISOString()}
          >
            {formatShortDay(props.hit.updatedAt)}
          </time>
        </span>
        <Show when={props.hint !== ""}>
          <span dir="auto" class="truncate text-sm text-fg-subtle">
            {props.hint}
          </span>
        </Show>
        <Show when={props.hit.snippet !== ""}>
          <p dir="auto" class="line-clamp-2 text-sm text-fg">
            <For each={snippetParts(props.hit.snippet)}>
              {(part) =>
                part.mark ? (
                  <mark class="rounded-sm bg-warning-tint px-0.5 text-fg-strong">{part.text}</mark>
                ) : (
                  part.text
                )
              }
            </For>
          </p>
        </Show>
      </div>
    </li>
  )
}
