/**
 * Results that enabled components give for a search (`GET /api/search/components`), one group per
 * component under its manifest's `contributes.search.title`. Asked only while some enabled
 * component provides search; a component's results link to its own pages.
 */
import { useLingui } from "@lingui/react/macro"
import { TableCard } from "@audit/ui/table.tsx"
import type { ComponentSearchGroup } from "@audit/domain/components/schema"
import { queryOptions, useQuery } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import { callApi } from "@audit/web-core/api"
import { useEnabledComponents } from "../../lib/extensions/enabled.ts"
import { componentHref, localized } from "@audit/web-core/extensions/text"

const NONE: ReadonlyArray<ComponentSearchGroup> = []

const componentSearchQuery = (q: string) =>
  queryOptions({
    queryKey: ["search", "components", q],
    // A component's results are extra: when they fail, the app's own results still show.
    queryFn: ({ signal }) =>
      callApi((api) => api.search.components({ query: { q } }), signal).catch(() => NONE),
    staleTime: 30_000,
  })

/** Groups with at least one hit for `query`; none while no enabled component provides search. */
export const useComponentSearch = (query: string): ReadonlyArray<ComponentSearchGroup> => {
  const q = query.trim()
  const searchable = useEnabledComponents().some((component) => component.contributes.search)
  const groups = useQuery({ ...componentSearchQuery(q), enabled: searchable && q !== "" })
  return searchable && q !== ""
    ? (groups.data ?? NONE).filter((group) => group.hits.length > 0)
    : NONE
}

/** The groups on the search page, below the app's own results. */
export function ComponentSearchResults({ query }: { readonly query: string | undefined }) {
  const { i18n } = useLingui()
  const router = useRouter()
  const groups = useComponentSearch(query ?? "")
  const dateFormat = new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium" })
  return groups.map((group) => {
    const title = localized(group.title, i18n.locale)
    return (
      <section key={group.componentId} aria-label={title} className="mt-6 space-y-2">
        <h2 className="text-sm font-semibold text-fg-strong">{title}</h2>
        <TableCard>
          <ol className="divide-y divide-hairline">
            {group.hits.map((hit) => (
              <li key={hit.id} className="space-y-1 p-3">
                <div className="flex items-center justify-end text-xs text-fg-muted">
                  <span>{dateFormat.format(hit.updatedAt)}</span>
                </div>
                {/* A hit's path may carry a query, which the router keeps as given. */}
                <a
                  href={componentHref(group.componentId, hit.path)}
                  className="font-medium hover:underline"
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
                      return
                    event.preventDefault()
                    router.history.push(componentHref(group.componentId, hit.path))
                  }}
                >
                  {hit.title}
                </a>
                {hit.snippet !== "" && <p className="text-sm text-fg-muted">{hit.snippet}</p>}
              </li>
            ))}
          </ol>
        </TableCard>
      </section>
    )
  })
}
