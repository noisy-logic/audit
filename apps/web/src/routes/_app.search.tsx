import { Trans, useLingui } from "@lingui/react/macro"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { t as tMacro } from "@lingui/core/macro"
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { useEffect, useState, type ReactNode } from "react"
import { AtSign, CalendarRange, FolderKanban, Search, SearchX, User } from "lucide-react"
import type { ProjectId, UserId } from "@audit/domain/ids"
import type { SearchHit, SearchQuery } from "@audit/domain/search/schema"
import { Button } from "@audit/ui/button.tsx"
import { DateField } from "@audit/ui/date-field.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { TableCard } from "@audit/ui/table.tsx"
import { EntityContextMenu } from "../components/actions/entity-menu.tsx"
import { EmptyState, ErrorMessage, PageBody, PageHeader } from "../components/feedback.tsx"
import { ComponentSearchResults } from "../components/extensions/search-results.tsx"
import { FilterBar, FilterOptions } from "../components/filter-bar.tsx"
import { EntityTypeIcon, useEntityTypeLabel } from "../components/search/entity-type.tsx"
import { linkTo } from "@audit/web-core/entity-links"
import { callApi } from "@audit/web-core/api"
import { membersQuery, projectsQuery } from "@audit/web-core/queries"
import { searchKeys, snippetParts } from "@audit/web-core/search"

const PAGE_SIZE = 20
const TYPING_DELAY = 300

/** Entity types the search page can filter on. */
const SEARCH_TYPES = [
  "task",
  "doc",
  "message",
  "channel",
  "event",
  "user",
  "team",
  "project",
] as const
type SearchType = (typeof SEARCH_TYPES)[number]

/** URL state of the search page; each key is always present and `undefined` when unset. */
export interface SearchParams {
  readonly q: string | undefined
  readonly types: string | undefined
  readonly projectId: string | undefined
  readonly authorId: string | undefined
  readonly from: string | undefined
  readonly to: string | undefined
  readonly mentionsMe: boolean | undefined
  /** Where the first page starts; "Load more" pages on from there without touching the URL. */
  readonly cursor: string | undefined
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined

export const Route = createFileRoute("/_app/search")({
  validateSearch: (raw: Record<string, unknown>): SearchParams => ({
    q: text(raw.q),
    types: text(raw.types),
    projectId: text(raw.projectId),
    authorId: text(raw.authorId),
    from: text(raw.from),
    to: text(raw.to),
    mentionsMe: raw.mentionsMe === true || raw.mentionsMe === "true" ? true : undefined,
    cursor: text(raw.cursor),
  }),
  staticData: { crumb: () => ({ label: tMacro`Search` }) },
  component: SearchPage,
})

/** Maps URL state to the API query (without the cursor). Dates are inclusive days in UTC. */
const toSearchQuery = (params: SearchParams): SearchQuery => ({
  limit: PAGE_SIZE,
  ...(params.q === undefined ? {} : { q: params.q }),
  ...(params.types === undefined ? {} : { types: params.types }),
  ...(params.projectId === undefined ? {} : { projectId: params.projectId as ProjectId }),
  ...(params.authorId === undefined ? {} : { authorId: params.authorId as UserId }),
  ...(params.from === undefined ? {} : { updatedFrom: new Date(`${params.from}T00:00:00.000Z`) }),
  ...(params.to === undefined ? {} : { updatedTo: new Date(`${params.to}T23:59:59.999Z`) }),
  ...(params.mentionsMe === true ? { mentionsMe: "true" as const } : {}),
})

/** Adds or removes one type from the comma-separated `types` filter. */
const toggleType = (
  types: string | undefined,
  type: SearchType,
  on: boolean,
): string | undefined => {
  const current = (types ?? "").split(",").filter((entry) => entry !== "")
  const next = on
    ? [...current.filter((entry) => entry !== type), type]
    : current.filter((entry) => entry !== type)
  return next.length === 0 ? undefined : next.join(",")
}

function SearchPage() {
  const { t, i18n } = useLingui()
  const params = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const projects = useQuery(projectsQuery)
  const members = useQuery(membersQuery)
  const typeLabel = useEntityTypeLabel()

  const query = toSearchQuery(params)
  const results = useInfiniteQuery({
    queryKey: [...searchKeys.results(query), "pages", params.cursor ?? null],
    initialPageParam: params.cursor,
    queryFn: ({ pageParam }) =>
      callApi((api) =>
        api.search.search({
          query: pageParam === undefined ? query : { ...query, cursor: pageParam },
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
  const hits = results.data?.pages.flatMap((page) => page.hits) ?? []
  const lastPage = results.data?.pages.at(-1)

  /** Changing any filter starts again from the first page. */
  const update = (patch: Partial<SearchParams>) =>
    void navigate({ search: (prev) => ({ ...prev, ...patch, cursor: undefined }) })

  const typeLabels: Record<SearchType, string> = {
    task: t`Tasks`,
    doc: t`Docs`,
    message: t`Messages`,
    channel: t`Channels`,
    event: t`Events`,
    user: t`People`,
    team: t`Teams`,
    project: t`Projects`,
  }
  const selectedTypes = (params.types ?? "").split(",").filter((entry) => entry !== "")
  const dateFormat = new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium" })
  const projectName = (id: string | null) =>
    id === null ? undefined : projects.data?.find((project) => project.id === id)?.name
  const filtered =
    params.types !== undefined ||
    params.projectId !== undefined ||
    params.authorId !== undefined ||
    params.from !== undefined ||
    params.to !== undefined ||
    params.mentionsMe === true

  const clearFilters = () =>
    update({
      types: undefined,
      projectId: undefined,
      authorId: undefined,
      from: undefined,
      to: undefined,
      mentionsMe: undefined,
    })

  const range =
    params.from !== undefined && params.to !== undefined
      ? `${params.from} – ${params.to}`
      : params.from !== undefined
        ? t`From ${params.from}`
        : params.to !== undefined
          ? t`Until ${params.to}`
          : undefined

  return (
    <PageBody width="list">
      <PageHeader
        title={t`Search`}
        description={t`Find tasks, docs, messages, events, people and projects you can see.`}
      />
      <div className="space-y-4">
        <SearchField value={params.q ?? ""} onChange={(q) => update({ q: text(q) })} />

        <fieldset className="-mx-1 flex min-w-0 gap-1.5 overflow-x-auto px-1 py-0.5 [scrollbar-width:none]">
          <legend className="sr-only">{t`Types`}</legend>
          <TypeChip
            pressed={selectedTypes.length === 0}
            onClick={() => update({ types: undefined })}
          >
            {t`All types`}
          </TypeChip>
          {SEARCH_TYPES.map((type) => (
            <TypeChip
              key={type}
              pressed={selectedTypes.includes(type)}
              onClick={() =>
                update({ types: toggleType(params.types, type, !selectedTypes.includes(type)) })
              }
            >
              <EntityTypeIcon type={type} className="size-3.5 shrink-0" />
              {typeLabels[type]}
            </TypeChip>
          ))}
        </fieldset>

        <FilterBar
          label={t`Search filters`}
          onClear={clearFilters}
          filters={[
            {
              id: "project",
              label: t`Project`,
              icon: FolderKanban,
              value: projectName(params.projectId ?? null) ?? params.projectId,
              onClear: () => update({ projectId: undefined }),
              editor: (close) => (
                <FilterOptions
                  label={t`Project`}
                  value={params.projectId}
                  options={(projects.data ?? []).map((project) => ({
                    value: project.id,
                    label: project.name,
                  }))}
                  onPick={(value) => {
                    update({ projectId: value })
                    close()
                  }}
                />
              ),
            },
            {
              id: "author",
              label: t`Author`,
              icon: User,
              value:
                params.authorId === undefined
                  ? undefined
                  : (members.data?.find((member) => member.userId === params.authorId)
                      ?.displayName ?? params.authorId),
              onClear: () => update({ authorId: undefined }),
              editor: (close) => (
                <FilterOptions
                  label={t`Author`}
                  value={params.authorId}
                  options={(members.data ?? []).map((member) => ({
                    value: member.userId,
                    label: member.displayName,
                  }))}
                  onPick={(value) => {
                    update({ authorId: value })
                    close()
                  }}
                />
              ),
            },
            {
              id: "updated",
              label: t`Updated`,
              icon: CalendarRange,
              value: range,
              onClear: () => update({ from: undefined, to: undefined }),
              editor: (close) => (
                <DateRangeEditor
                  from={params.from}
                  to={params.to}
                  onApply={(from, to) => {
                    update({ from, to })
                    close()
                  }}
                />
              ),
            },
            {
              id: "mentions",
              label: t`Mentions`,
              icon: AtSign,
              value: params.mentionsMe === true ? t`Mentions me` : undefined,
              onClear: () => update({ mentionsMe: undefined }),
              editor: (close) => (
                <FilterOptions
                  label={t`Mentions`}
                  value={params.mentionsMe === true ? "me" : undefined}
                  options={[{ value: "me", label: t`Mentions me` }]}
                  onPick={() => {
                    update({ mentionsMe: true })
                    close()
                  }}
                />
              ),
            },
          ]}
        />

        <section aria-label={t`Results`} aria-busy={results.isPending ? "true" : undefined}>
          {results.isError && (
            <ErrorMessage error={results.error} onRetry={() => void results.refetch()} />
          )}
          {results.isPending && <ResultsSkeleton />}
          {/* An empty page with a cursor means the server stopped scanning, not that nothing matched. */}
          {results.isSuccess && hits.length === 0 && lastPage?.nextCursor === null && (
            <EmptyState
              icon={params.q === undefined ? Search : SearchX}
              title={params.q === undefined ? t`Nothing to show yet.` : t`No results.`}
              description={
                params.q === undefined
                  ? t`Type a word or a task key such as ENG-12 to search.`
                  : t`Check the spelling, or search with fewer words or filters.`
              }
              {...(filtered
                ? {
                    action: (
                      <Button variant="outline" onClick={clearFilters}>
                        {t`Clear filters`}
                      </Button>
                    ),
                  }
                : {})}
            />
          )}
          {results.isSuccess && (hits.length > 0 || lastPage?.nextCursor !== null) && (
            <TableCard
              footer={
                <>
                  <span>
                    {params.q === undefined ? t`Recently updated first` : t`Best matches first`}
                  </span>
                  {results.hasNextPage && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={results.isFetchingNextPage}
                      onClick={() => void results.fetchNextPage()}
                    >
                      {hits.length === 0 ? t`Search further` : t`Load more`}
                    </Button>
                  )}
                </>
              }
            >
              {hits.length === 0 ? (
                <p className="px-4 py-6 text-center text-base text-fg-muted">
                  <Trans>No matches in the part searched so far.</Trans>
                </p>
              ) : (
                <ol className="divide-y divide-hairline">
                  {hits.map((hit) => (
                    <ResultRow
                      key={`${hit.type}:${hit.entityId}`}
                      hit={hit}
                      typeLabel={typeLabel(hit.type)}
                      project={projectName(hit.projectId)}
                      date={dateFormat.format(hit.updatedAt)}
                    />
                  ))}
                </ol>
              )}
            </TableCard>
          )}
          <ComponentSearchResults query={params.q} />
        </section>
      </div>
    </PageBody>
  )
}

/** The one search field: results follow as you type; Enter searches at once. */
function SearchField({
  value,
  onChange,
}: {
  readonly value: string
  readonly onChange: (value: string) => void
}) {
  const { t } = useLingui()
  const [draft, setDraft] = useState(value)
  const [synced, setSynced] = useState(value)
  // A value set from outside (back button, a link) replaces what was typed.
  if (synced !== value) {
    setSynced(value)
    if (draft.trim() !== value) setDraft(value)
  }
  useEffect(() => {
    if (draft.trim() === value) return
    const timer = window.setTimeout(() => onChange(draft.trim()), TYPING_DELAY)
    return () => window.clearTimeout(timer)
  }, [draft, value, onChange])
  return (
    <form
      aria-label={t`Search`}
      onSubmit={(event) => {
        event.preventDefault()
        onChange(draft.trim())
      }}
    >
      <Label htmlFor="search-q" className="sr-only">
        {t`Search`}
      </Label>
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted"
        />
        <Input
          id="search-q"
          name="q"
          type="search"
          autoComplete="off"
          placeholder={t`Search everything…`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          aria-describedby="search-q-hint"
          className="h-11 ps-9 text-base"
        />
      </div>
      <p id="search-q-hint" className="mt-1.5 text-xs text-fg-muted">
        <Trans>
          Search by words or a task key such as ENG-12. Add tag:area/topic to find items with a tag.
        </Trans>
      </p>
    </form>
  )
}

function TypeChip({
  pressed,
  onClick,
  children,
}: {
  readonly pressed: boolean
  readonly onClick: () => void
  readonly children: ReactNode
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={pressed ? "secondary" : "ghost"}
      aria-pressed={pressed}
      onClick={onClick}
      className={`shrink-0 rounded-full ${pressed ? "ring-1 ring-line" : "text-fg-muted"}`}
    >
      {children}
    </Button>
  )
}

/** From and to dates, applied together. */
function DateRangeEditor({
  from,
  to,
  onApply,
}: {
  readonly from: string | undefined
  readonly to: string | undefined
  readonly onApply: (from: string | undefined, to: string | undefined) => void
}) {
  const { t } = useLingui()
  const [start, setStart] = useState(from ?? "")
  const [end, setEnd] = useState(to ?? "")
  return (
    <form
      className="grid gap-3 p-3"
      onSubmit={(event) => {
        event.preventDefault()
        onApply(text(start), text(end))
      }}
    >
      <div className="grid gap-1">
        <Label htmlFor="search-from">{t`From`}</Label>
        <DateField id="search-from" clearable value={start} max={end} onValueChange={setStart} />
      </div>
      <div className="grid gap-1">
        <Label htmlFor="search-to">{t`To`}</Label>
        <DateField id="search-to" clearable value={end} min={start} onValueChange={setEnd} />
      </div>
      <Button type="submit" size="sm">
        {t`Apply`}
      </Button>
    </form>
  )
}

const HIT_LINK =
  "block truncate text-base font-medium text-fg-strong outline-none after:absolute after:inset-0 hover:underline focus-visible:after:ring-2 focus-visible:after:ring-focus focus-visible:after:ring-inset"

function ResultRow({
  hit,
  typeLabel,
  project,
  date,
}: {
  readonly hit: SearchHit
  readonly typeLabel: string
  readonly project: string | undefined
  readonly date: string
}) {
  return (
    <EntityContextMenu
      target={{
        kind: "entity",
        ref: {
          id: hit.entityId,
          type: hit.type,
          title: hit.title,
          restricted: false,
          deleted: false,
        },
        href: hit.url,
      }}
    >
      <li className="relative flex gap-3 px-4 py-3 hover:bg-tint/50">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-recessed">
          <EntityTypeIcon type={hit.type} />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          {hit.url.startsWith("/files/") ? (
            // A file's preview is served outside the app's routes.
            <a href={hit.url} target="_blank" rel="noopener" className={HIT_LINK}>
              {hit.title}
            </a>
          ) : (
            <Link {...linkTo(hit.url)} className={HIT_LINK}>
              {hit.title}
            </Link>
          )}
          {hit.snippet !== "" && (
            <p className="line-clamp-2 text-sm text-fg-muted">
              {snippetParts(hit.snippet).map((part, index) =>
                part.mark ? (
                  <mark
                    key={index}
                    className="rounded-sm bg-warning/30 px-0.5 font-medium text-fg-strong"
                  >
                    {part.text}
                  </mark>
                ) : (
                  <span key={index}>{part.text}</span>
                ),
              )}
            </p>
          )}
          {/* Each separator travels with the part after it, so a wrapped line never ends on "·". */}
          <p className="flex flex-wrap gap-x-2 text-xs text-fg-muted">
            <span>{typeLabel}</span>
            {project !== undefined && (
              <span>
                <span aria-hidden="true" className="me-2">
                  ·
                </span>
                {project}
              </span>
            )}
            <span className="whitespace-nowrap">
              <span aria-hidden="true" className="me-2">
                ·
              </span>
              {date}
            </span>
          </p>
        </div>
      </li>
    </EntityContextMenu>
  )
}

function ResultsSkeleton() {
  return (
    <TableCard aria-hidden="true">
      <ul className="divide-y divide-hairline">
        {Array.from({ length: 6 }, (_, index) => (
          <li key={index} className="flex gap-3 px-4 py-3">
            <Skeleton className="size-7 rounded-md" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-3 w-5/6" />
              <Skeleton className="h-3 w-1/4" />
            </div>
          </li>
        ))}
      </ul>
    </TableCard>
  )
}
