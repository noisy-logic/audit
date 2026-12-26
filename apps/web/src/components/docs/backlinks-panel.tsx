import { useLingui } from "@lingui/react/macro"
import { Link2 } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import type { Backlink } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { backlinkHref, linkTo } from "@audit/web-core/entity-links"
import { EntityContextMenu } from "../actions/entity-menu.tsx"
import { EmptyState, ErrorMessage, LoadingRows } from "../feedback.tsx"
import { backlinksQuery } from "@audit/web-core/docs/queries"
import { BacklinkKinds } from "./backlink-kinds.tsx"

interface BacklinksPanelProps {
  readonly entityId: EntityId
}

/**
 * What a backlink row is called: its title, and for a comment the task or doc it is on. A message
 * comes titled `#channel · author` from the server.
 */
export function useBacklinkLabel() {
  const { t } = useLingui()
  return (item: Backlink) =>
    item.sourceType === "comment" ? t`Comment on ${item.sourceTitle}` : item.sourceTitle
}

/**
 * A backlink's source as a link to the exact place it opens (`backlinkHref`), with Open and Copy
 * link in its context menu. A source without a page is plain text.
 */
export function BacklinkSource({ item }: { readonly item: Backlink }) {
  const label = useBacklinkLabel()(item)
  const href = backlinkHref(item)
  if (href === undefined) return <span className="font-medium">{label}</span>
  return (
    <EntityContextMenu
      target={{
        kind: "entity",
        ref: {
          id: item.sourceId,
          type: item.sourceType,
          title: label,
          restricted: false,
          deleted: false,
          ...(item.projectKey === undefined ? {} : { projectKey: item.projectKey }),
          ...(item.number === undefined ? {} : { number: item.number }),
          ...(item.channelId === undefined ? {} : { channelId: item.channelId }),
        },
        href,
      }}
    >
      <Link {...linkTo(href)} className="font-medium text-link underline">
        {label}
      </Link>
    </EntityContextMenu>
  )
}

/** Docs, tasks, messages, comments and events that link to this entity, grouped by source type. */
export const BacklinksPanel = ({ entityId }: BacklinksPanelProps) => {
  const { t } = useLingui()
  const backlinks = useQuery(backlinksQuery(entityId))
  if (backlinks.isPending) return <LoadingRows />
  if (backlinks.isError) return <ErrorMessage error={backlinks.error} />
  const groups = backlinks.data
  if (groups.every((group) => group.items.length === 0)) {
    return <EmptyState size="sm" icon={Link2} title={t`No backlinks yet.`} />
  }
  const groupTitle: Record<string, string> = {
    doc: t`Docs`,
    task: t`Tasks`,
    message: t`Messages`,
    comment: t`Comments`,
    event: t`Events`,
  }
  return (
    <div className="space-y-4 pt-3">
      {groups
        .filter((group) => group.items.length > 0)
        .map((group) => (
          <section key={group.type} className="space-y-2">
            <h3 className="text-xs font-medium text-fg-muted">
              {groupTitle[group.type] ?? group.type}{" "}
              <span className="tabular-nums">({group.items.length})</span>
            </h3>
            <ul className="space-y-2">
              {group.items.map((item) => (
                <li key={item.sourceId} className="rounded-md border p-2 text-sm">
                  <BacklinkSource item={item} /> <BacklinkKinds kinds={item.kinds} />
                  {item.snippet !== "" && (
                    <p className="mt-1 text-xs text-fg-muted">{item.snippet}</p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
    </div>
  )
}
