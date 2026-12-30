/**
 * The tags view: every tag the person can see used, nested by `/` as in Obsidian, and the docs
 * and tasks carrying the chosen tag or one nested under it.
 */
import type { TagCount, TaggedItem } from "@audit/domain/tags/schema"
import { EmptyState } from "@audit/kit/empty"
import { PageHeader } from "@audit/kit/page"
import { cx, navRow, page } from "@audit/kit/recipes.ts"
import { SkeletonText } from "@audit/kit/skeleton"
import { docHref, taskPageHref } from "@audit/web-core/entity-links"
import { formatShortDay } from "@audit/web-core/time"
import { tagItemsQuery, tagTreeQuery } from "@audit/web-core/tags/queries"
import { plural, t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import CircleCheck from "lucide-solid/icons/circle-check"
import FileText from "lucide-solid/icons/file-text"
import Hash from "lucide-solid/icons/hash"
import { createMemo, For, Show, type Accessor } from "solid-js"
import { LinkMenu } from "../editor/link-menu.tsx"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"

interface TagRow {
  readonly path: string
  readonly name: string
  readonly depth: number
  /** Docs and tasks carrying it or a tag nested under it. */
  readonly total: number
}

/** The tags as a nested list: each path's parents listed above it, counts summed upwards. */
const tagRows = (tags: ReadonlyArray<TagCount>): ReadonlyArray<TagRow> => {
  const totals = new Map<string, number>()
  for (const tag of tags) {
    const parts = tag.path.split("/")
    for (let end = 1; end <= parts.length; end++) {
      const path = parts.slice(0, end).join("/")
      totals.set(path, (totals.get(path) ?? 0) + tag.docs + tag.tasks)
    }
  }
  return [...totals.keys()]
    .toSorted((a, b) => a.localeCompare(b))
    .map((path) => {
      const parts = path.split("/")
      return {
        path,
        name: parts.at(-1) ?? path,
        depth: parts.length - 1,
        total: totals.get(path) ?? 0,
      }
    })
}

const itemHref = (item: TaggedItem): string =>
  item.type === "doc"
    ? docHref(item.id, item.projectSlug)
    : taskPageHref({ id: item.id, projectSlug: item.projectSlug, number: item.number ?? 0 })

export const TagsPage = (props: { readonly tag: Accessor<string | undefined> }) => {
  usePageTitle(() => (props.tag() === undefined ? t`Tags` : `#${props.tag()}`))
  useTopBar({ phone: { title: t`Tags` } })
  const tree = useQuery(() => tagTreeQuery)
  const rows = createMemo(() => (tree.isSuccess ? tagRows(tree.data) : []))
  const items = useQuery(() => ({
    ...tagItemsQuery(props.tag() ?? ""),
    enabled: props.tag() !== undefined,
  }))
  return (
    <div class={cx(page.frame, page.directory, "flex flex-col gap-6")}>
      <PageHeader title={t`Tags`} icon={Hash} count={rows().length} />
      {/* No tags at all: one state that says how to make one, not a list and a picker of nothing. */}
      <Show
        when={!tree.isSuccess || rows().length > 0}
        fallback={
          <EmptyState
            icon={Hash}
            title={t`No tags yet`}
            description={t`Write #name in a doc or a task to tag it; its tags list here, with everything that carries them.`}
          />
        }
      >
        <div class="flex flex-col gap-6 md:flex-row">
          <nav aria-label={t`Tags`} class="md:w-64 md:shrink-0">
            <Show when={tree.isSuccess} fallback={<SkeletonText lines={5} />}>
              <LinkMenu links="a[href]">
                <ul class="-ms-3 flex flex-col gap-px">
                  <For each={rows()}>
                    {(row) => (
                      <li>
                        <a
                          href={`/tags?tag=${encodeURIComponent(row.path)}`}
                          aria-current={props.tag() === row.path ? "page" : undefined}
                          class={cx(navRow, "gap-2")}
                          style={{ "padding-inline-start": `${12 + row.depth * 14}px` }}
                        >
                          <span class="min-w-0 flex-1 truncate">
                            <span class="sr-only">#{row.path}</span>
                            <span aria-hidden="true">#{row.name}</span>
                          </span>
                          <span class="text-xs text-fg-subtle tabular-nums">{row.total}</span>
                        </a>
                      </li>
                    )}
                  </For>
                </ul>
              </LinkMenu>
            </Show>
          </nav>
          <section class="min-w-0 flex-1" aria-label={t`Tagged items`}>
            <Show
              when={props.tag()}
              keyed
              fallback={
                <EmptyState
                  icon={Hash}
                  title={t`Choose a tag`}
                  description={t`Docs and tasks carrying it show here, with those of its nested tags.`}
                />
              }
            >
              {(tag) => (
                <section class="flex flex-col gap-3">
                  <h2 class="text-lg font-semibold text-fg-strong">#{tag}</h2>
                  <Show when={items.isSuccess} fallback={<SkeletonText lines={4} />}>
                    <Show
                      when={(items.data ?? []).length > 0}
                      fallback={
                        <p class="text-sm text-fg-subtle">{t`Nothing you can see carries this tag.`}</p>
                      }
                    >
                      <p class="text-sm text-fg-subtle">
                        {plural(items.data?.length ?? 0, { one: "# item", other: "# items" })}
                      </p>
                      <ul class="divide-y divide-hairline rounded-lg ring-1 ring-line">
                        <For each={items.data}>
                          {(item) => (
                            <li class="flex min-h-11 items-center gap-3 px-3 py-2">
                              {item.type === "doc" ? (
                                <FileText
                                  size={16}
                                  aria-hidden="true"
                                  class="shrink-0 text-fg-subtle"
                                />
                              ) : (
                                <CircleCheck
                                  size={16}
                                  aria-hidden="true"
                                  class="shrink-0 text-fg-subtle"
                                />
                              )}
                              <a
                                href={itemHref(item)}
                                class="min-w-0 flex-1 truncate text-base text-fg hover:underline"
                              >
                                {item.title}
                              </a>
                              <span class="hidden shrink-0 text-xs text-fg-subtle sm:inline">
                                {item.tags.map((path) => `#${path}`).join(" ")}
                              </span>
                              <time
                                class="shrink-0 text-xs text-fg-subtle tabular-nums"
                                dateTime={item.updatedAt.toISOString()}
                              >
                                {formatShortDay(item.updatedAt)}
                              </time>
                            </li>
                          )}
                        </For>
                      </ul>
                    </Show>
                  </Show>
                </section>
              )}
            </Show>
          </section>
        </div>
      </Show>
    </div>
  )
}
