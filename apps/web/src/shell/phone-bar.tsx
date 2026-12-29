import { entryPath, isEntryActive, type NavEntry } from "@audit/web-core/navigation"
import { openCommandPalette } from "@audit/web-core/palette/store"
import { t } from "@lingui/core/macro"
import Ellipsis from "lucide-solid/icons/ellipsis"
import Search from "lucide-solid/icons/search"
import { For, Show, type Accessor } from "solid-js"
import { badgeLabel, badgeText, EntryBadge } from "./entry-badge.tsx"
import { navIcon } from "./nav.ts"

const tab =
  "flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-1 text-xs font-medium text-fg-subtle aria-[current=page]:text-fg-strong"

/**
 * The phone's bottom bar: the main places, search, and More, which opens the sidebar as a
 * drawer (the project's views inside a project). Search is the current tab on the search page;
 * on a page none of the tabs holds (Mail, Admin) More is: the page is one of those it opens.
 */
export const PhoneBar = (props: {
  entries: Accessor<ReadonlyArray<NavEntry>>
  pathname: string
  onMore: () => void
}) => {
  const searching = () => props.pathname === "/search" || props.pathname.startsWith("/search/")
  const elsewhere = () =>
    !searching() &&
    !props.entries().some((entry) => isEntryActive(entry, props.pathname, undefined))
  return (
    <nav
      aria-label={t`Primary`}
      data-phone-bar=""
      class="flex shrink-0 items-stretch gap-1 border-t border-line bg-surface px-2 pt-1 pb-(--safe-bottom) md:hidden"
    >
      <For each={props.entries()}>
        {(entry) => {
          const Glyph = navIcon(entry.icon)
          return (
            <a
              href={entryPath(entry, undefined)}
              class={tab}
              aria-current={isEntryActive(entry, props.pathname, undefined) ? "page" : undefined}
            >
              <EntryBadge entry={entry}>
                {(count) => (
                  <>
                    {/* The count sits beside the icon, never over it: the tab is known by it. */}
                    <span class="relative">
                      <Glyph size={20} aria-hidden="true" />
                      <Show when={count() > 0}>
                        <span
                          aria-hidden="true"
                          class="absolute start-full -top-1.5 ms-0.5 min-w-4 rounded-full bg-fg-strong px-1 text-center text-xs font-semibold text-surface tabular-nums ring-2 ring-surface"
                        >
                          {badgeText(count())}
                        </span>
                      </Show>
                    </span>
                    <span class="max-w-full truncate short:sr-only">
                      {(entry.tabLabel ?? entry.label)()}
                      <Show when={count() > 0}>
                        <span class="sr-only">, {badgeLabel(entry, count())}</span>
                      </Show>
                    </span>
                  </>
                )}
              </EntryBadge>
            </a>
          )
        }}
      </For>
      <button
        type="button"
        class={tab}
        aria-current={searching() ? "page" : undefined}
        onClick={openCommandPalette}
      >
        <Search size={20} aria-hidden="true" />
        <span class="short:sr-only">{t`Search`}</span>
      </button>
      <button
        type="button"
        class={tab}
        aria-current={elsewhere() ? "page" : undefined}
        onClick={() => props.onMore()}
      >
        <Ellipsis size={20} aria-hidden="true" />
        <span class="short:sr-only">{t`More`}</span>
      </button>
    </nav>
  )
}
