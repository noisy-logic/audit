/**
 * What links to an item, each source once: a doc, a task, a message, a comment, an event. Every
 * row is named so it reads on its own ("Comment on Onboarding", "#general · Mia") and opens where
 * its source is; a source without a page is listed without a link. Right click copies its link.
 */
import type { Backlink } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { backlinksQuery } from "@audit/web-core/docs/queries"
import { backlinkHref } from "@audit/web-core/entity-links"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { For, Show, type JSX } from "solid-js"
import { LinkMenu } from "./link-menu.tsx"

/** A source's name in a list of backlinks: a comment is named after what it is on. */
export const backlinkLabel = (link: Backlink): string =>
  link.sourceType === "comment" ? t`Comment on ${link.sourceTitle}` : link.sourceTitle

const row =
  "flex w-full min-w-0 flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-start text-sm text-fg hover:bg-tint focus-inset outline-none pointer-coarse:min-h-11"

export const BacklinkList = (props: {
  readonly entityId: EntityId
  /** What shows while nothing links here, and while loading. */
  readonly empty: (loading: boolean) => JSX.Element
  readonly class?: string
}) => {
  const links = useQuery(() => backlinksQuery(props.entityId))
  const items = () => (links.data ?? []).flatMap((group) => group.items)
  return (
    <Show when={links.isSuccess && items().length > 0} fallback={props.empty(!links.isSuccess)}>
      <LinkMenu links="a[href]">
        <ul class={props.class}>
          <For each={items()}>
            {(link) => (
              <li>
                <Show
                  when={backlinkHref(link)}
                  fallback={
                    <div class={row}>
                      <span class="w-full truncate font-medium" dir="auto">
                        {backlinkLabel(link)}
                      </span>
                    </div>
                  }
                >
                  {(path) => (
                    <a href={path()} class={row}>
                      <span class="w-full truncate font-medium" dir="auto">
                        {backlinkLabel(link)}
                      </span>
                      <span class="line-clamp-2 text-xs text-fg-subtle" dir="auto">
                        {link.snippet}
                      </span>
                    </a>
                  )}
                </Show>
              </li>
            )}
          </For>
        </ul>
      </LinkMenu>
    </Show>
  )
}
