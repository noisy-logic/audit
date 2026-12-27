/**
 * The search page's address and what it asks the server: the words, the types, a project, a
 * person, a time and a page size. The palette searches the same way (`searchResultsQuery` with the
 * same words and types), so both list the same hits in the same order.
 */
import type { ProjectId, UserId } from "@audit/domain/ids"
import type { SearchQuery } from "@audit/domain/search/schema"
import { callApi } from "./api.ts"
import { infiniteQueryOptions, queryOptions } from "./query.ts"
import { searchKeys } from "./search.ts"

/** Hits per page of the search page. */
export const SEARCH_PAGE_SIZE = 20

/** Updated within this many days before today; `custom` uses `from` and `to`. */
export const SEARCH_TIMES = ["day", "week", "month", "year", "custom"] as const
export type SearchTime = (typeof SEARCH_TIMES)[number]

const TIME_DAYS: Readonly<Record<Exclude<SearchTime, "custom">, number>> = {
  day: 1,
  week: 7,
  month: 31,
  year: 366,
}

/** The search page's address; every key optional. */
export interface SearchAddress {
  readonly q?: string
  /** Entity types, comma-separated in the address. */
  readonly types?: ReadonlyArray<string>
  readonly project?: ProjectId
  /** Who wrote or changed the hit. */
  readonly person?: UserId
  readonly time?: SearchTime
  /** `custom` time only: ISO days, both inclusive. */
  readonly from?: string
  readonly to?: string
  readonly mentions?: true
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY = /^\d{4}-\d{2}-\d{2}$/
const TYPE = /^[a-z][a-z0-9_]*(?::[a-z][a-z0-9_-]*)?$/

const isTime = (value: unknown): value is SearchTime =>
  typeof value === "string" && (SEARCH_TIMES as ReadonlyArray<string>).includes(value)

/** Each key of the address on its own: one that does not fit is dropped. */
export const validateSearchAddress = (search: Record<string, unknown>): SearchAddress => {
  const { q, types, project, person, time, from, to, mentions } = search
  // The router reads `q=34` as a number.
  const words = typeof q === "string" || typeof q === "number" ? String(q).trim().slice(0, 200) : ""
  // A link may write `types=task,doc`; the router writes the list it was given.
  const listed: ReadonlyArray<unknown> =
    typeof types === "string" ? types.split(",") : Array.isArray(types) ? types : []
  const typeList = listed.filter(
    (type): type is string => typeof type === "string" && TYPE.test(type),
  )
  const custom = time === "custom"
  return {
    ...(words === "" ? {} : { q: words }),
    ...(typeList.length === 0 ? {} : { types: typeList }),
    ...(typeof project === "string" && UUID.test(project) ? { project: project as ProjectId } : {}),
    ...(typeof person === "string" && UUID.test(person) ? { person: person as UserId } : {}),
    ...(isTime(time) ? { time } : {}),
    ...(custom && typeof from === "string" && DAY.test(from) ? { from } : {}),
    ...(custom && typeof to === "string" && DAY.test(to) ? { to } : {}),
    ...(mentions === true || mentions === "true" || mentions === 1
      ? { mentions: true as const }
      : {}),
  }
}

/** Midnight at the start of the local day `days` before `now`. */
const daysBefore = (now: Date, days: number) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1)

/** A local ISO day's start, or the start of the day after it (`end`). */
const localDay = (iso: string, end: boolean) => {
  const [year = 0, month = 1, day = 1] = iso.split("-").map(Number)
  return new Date(year, month - 1, day + (end ? 1 : 0))
}

/**
 * What the server is asked for this address, without the page: `types` defaults to `searchable`,
 * the types the interface has a page for, so the limit is not spent on hits nobody can open. A
 * time counts whole days in the reader's own time zone, today included.
 */
export const searchQueryOf = (
  address: SearchAddress,
  searchable: ReadonlyArray<string>,
  now: Date = new Date(),
): SearchQuery => {
  const types = (address.types ?? []).filter((type) => searchable.includes(type))
  const time = address.time
  const from =
    time === undefined
      ? undefined
      : time === "custom"
        ? address.from === undefined
          ? undefined
          : localDay(address.from, false)
        : daysBefore(now, TIME_DAYS[time])
  const to = time === "custom" && address.to !== undefined ? localDay(address.to, true) : undefined
  return {
    ...(address.q === undefined ? {} : { q: address.q }),
    types: (types.length === 0 ? searchable : types).join(","),
    ...(address.project === undefined ? {} : { projectId: address.project }),
    ...(address.person === undefined ? {} : { authorId: address.person }),
    ...(from === undefined ? {} : { updatedFrom: from }),
    ...(to === undefined ? {} : { updatedTo: new Date(to.getTime() - 1) }),
    ...(address.mentions === true ? { mentionsMe: "true" as const } : {}),
    limit: SEARCH_PAGE_SIZE,
  }
}

/** Whether the address asks anything at all: words, or a filter that narrows. */
export const asksSomething = (address: SearchAddress): boolean =>
  address.q !== undefined ||
  address.project !== undefined ||
  address.person !== undefined ||
  address.time !== undefined ||
  address.mentions === true

/** The search page's hits, a page at a time; the server's cursor leads to the next. */
export const searchPagesQuery = (query: SearchQuery) =>
  infiniteQueryOptions({
    queryKey: [...searchKeys.results(query), "pages"] as const,
    queryFn: ({ pageParam, signal }) =>
      callApi(
        (api) =>
          api.search.search({
            query: pageParam === null ? query : { ...query, cursor: pageParam },
          }),
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    staleTime: 15_000,
  })

/**
 * Installed components' results for `q`, a group per component under its own title. A
 * component's results are the person's own: mail finds only their mail.
 */
export const componentSearchQuery = (q: string) =>
  queryOptions({
    queryKey: [...searchKeys.all, "components", q] as const,
    queryFn: ({ signal }) => callApi((api) => api.search.components({ query: { q } }), signal),
    staleTime: 15_000,
  })
