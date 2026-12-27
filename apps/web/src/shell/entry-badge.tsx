import type { NavEntry } from "@audit/web-core/navigation"
import { notificationUnreadCountQuery } from "@audit/web-core/queries"
import { useQuery } from "@tanstack/solid-query"
import { type Accessor, from, type JSX } from "solid-js"

/**
 * The count an entry shows: the inbox's unread, or what an installed component keeps. The count
 * goes to `children` as an accessor: a component's body runs untracked, so a number read here
 * would be the first one forever.
 */
export const EntryBadge = (props: {
  entry: NavEntry
  children: (count: Accessor<number>) => JSX.Element
}) => {
  const unread = useQuery(() => ({
    ...notificationUnreadCountQuery,
    enabled: props.entry.badge === "inbox",
  }))
  const live = props.entry.liveBadge
  const liveCount =
    live === undefined
      ? () => 0
      : from<number>((set) => {
          set(live.count())
          return live.subscribe(() => set(live.count()))
        })
  return props.children(() =>
    props.entry.badge === "inbox" ? (unread.data ?? 0) : (liveCount() ?? 0),
  )
}
