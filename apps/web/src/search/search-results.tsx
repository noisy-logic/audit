import type { ComponentSearchGroup } from "@audit/domain/components/schema"
import type { SearchHit } from "@audit/domain/search/schema"
import { Button } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { Skeleton } from "@audit/kit/skeleton"
import { componentHref, localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { plural, t } from "@lingui/core/macro"
import Puzzle from "lucide-solid/icons/puzzle"
import SearchIcon from "lucide-solid/icons/search"
import { For, Show } from "solid-js"
import { HitRow } from "./hit-row.tsx"

/** Where the workspace's own results stand: what the page's infinite query says of them. */
export interface ResultsState {
  readonly isError: boolean
  readonly isPending: boolean
  readonly hasNextPage: boolean
  readonly isFetchingNextPage: boolean
  readonly refetch: () => unknown
  readonly fetchNextPage: () => unknown
}

/**
 * The results: the workspace's own, ranked, a page at a time, then what each installed component
 * finds under its own title; "No results" when neither finds anything.
 */
export const SearchResults = (props: {
  state: ResultsState
  hits: ReadonlyArray<SearchHit>
  hintOf: (hit: SearchHit) => string
  groups: ReadonlyArray<ComponentSearchGroup>
}) => (
  <section aria-label={t`Results`} class="flex flex-col gap-3">
    <Show
      when={!props.state.isError}
      fallback={
        <ErrorState
          title={t`The search could not run`}
          description={t`Check your connection and try again.`}
          onRetry={() => void props.state.refetch()}
        />
      }
    >
      <Show
        when={!props.state.isPending}
        fallback={
          <div class="flex flex-col gap-4" aria-busy="true">
            <For each={[0, 1, 2, 3]}>{() => <Skeleton class="h-12" />}</For>
          </div>
        }
      >
        <Show
          when={props.hits.length > 0 || props.groups.length > 0 || props.state.hasNextPage}
          fallback={
            <EmptyState
              icon={SearchIcon}
              title={t`No results`}
              description={t`Try other words, or fewer filters.`}
            />
          }
        >
          <Show when={props.hits.length > 0}>
            <ol class="flex flex-col">
              <For each={props.hits}>{(hit) => <HitRow hit={hit} hint={props.hintOf(hit)} />}</For>
            </ol>
          </Show>
          <Show when={props.state.hasNextPage}>
            <div class="flex items-center justify-center gap-3">
              <Button
                size="sm"
                loading={props.state.isFetchingNextPage}
                onClick={() => void props.state.fetchNextPage()}
              >
                {props.hits.length === 0 ? t`Search further` : t`Show more results`}
              </Button>
            </div>
          </Show>
          <p class="sr-only" aria-live="polite">
            {plural(props.hits.length, { one: "# result", other: "# results" })}
          </p>
        </Show>
      </Show>
    </Show>
    <For each={props.groups}>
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
)
