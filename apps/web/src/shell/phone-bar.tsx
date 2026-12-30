import { entryPath, isEntryActive, type NavEntry } from "@audit/web-core/navigation"
import { openCommandPalette } from "@audit/web-core/palette/store"
import { t } from "@lingui/core/macro"
import Ellipsis from "lucide-solid/icons/ellipsis"
import Search from "lucide-solid/icons/search"
import { badge, cx } from "@audit/kit/recipes.ts"
import { For, Show, type Accessor } from "solid-js"
import { badgeLabel, badgeText, EntryBadge } from "./entry-badge.tsx"
import { navIcon } from "./nav.ts"
import { notFoundShown } from "./route-states.tsx"

// Below 400 px six labels share the row: a step smaller and tighter, so "Proyectos" fits whole.
const tab =
  "flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 text-[0.6875rem] font-medium tracking-tight text-fg-subtle min-[25rem]:px-1 min-[25rem]:text-xs min-[25rem]:tracking-normal aria-[current=page]:text-fg-strong"

/**
 * The phone's bottom bar: the main places, search, and More, which opens the sidebar as a
 * drawer (the project's views inside a project). Search is the current tab on the search page;
 * on a page none of the tabs holds (Mail, Admin) More is: the page is one of those it opens. An
 * address with no page is none of them.
 */
export const PhoneBar = (props: {
  entries: Accessor<ReadonlyArray<NavEntry>>
  pathname: string
  drawerOpen: boolean
  onMore: () => void
}) => {
  const searching = () => props.pathname === "/search" || props.pathname.startsWith("/search/")
  const elsewhere = () =>
    !searching() &&
    !notFoundShown() &&
    !props.entries().some((entry) => isEntryActive(entry, props.pathname, undefined))
  return (
    <nav
      aria-label={t`Tabs`}
      data-phone-bar=""
      class="flex shrink-0 items-stretch gap-1 border-t border-line bg-surface px-2 pt-1 pb-(--safe-bottom) md:hidden"
    >
      <For each={props.entries()}>
        {(entry) => {
          const Glyph = navIcon(entry.icon)
          return (
            <EntryBadge entry={entry}>
              {(count) => (
                <a
                  href={entryPath(entry, undefined)}
                  class={tab}
                  aria-current={
                    isEntryActive(entry, props.pathname, undefined) ? "page" : undefined
                  }
                  // Named in one piece: a hidden ", 20 unread" of its own is heard "Inbox , 20".
                  aria-label={
                    count() > 0
                      ? `${(entry.tabLabel ?? entry.label)()}, ${badgeLabel(count())}`
                      : undefined
                  }
                >
                  {/* The count sits beside the icon, never over it: the tab is known by it. */}
                  <span class="relative">
                    <Glyph size={20} aria-hidden="true" />
                    <Show when={count() > 0}>
                      <span
                        aria-hidden="true"
                        class={cx(
                          badge(),
                          "absolute start-full -top-1.5 ms-0.5 h-4 px-1.5 tabular-nums",
                        )}
                      >
                        {badgeText(count())}
                      </span>
                    </Show>
                  </span>
                  <span class="max-w-full truncate short:sr-only">
                    {(entry.tabLabel ?? entry.label)()}
                  </span>
                </a>
              )}
            </EntryBadge>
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
        aria-haspopup="dialog"
        aria-expanded={props.drawerOpen}
        onClick={() => props.onMore()}
      >
        <Ellipsis size={20} aria-hidden="true" />
        <span class="short:sr-only">{t`More`}</span>
      </button>
    </nav>
  )
}
