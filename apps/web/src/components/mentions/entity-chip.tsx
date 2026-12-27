import { useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { useContext } from "react"
import {
  Calendar,
  CircleCheck,
  FileText,
  FolderKanban,
  Hash,
  Lock,
  MessageSquare,
  AtSign,
  type LucideIcon,
} from "lucide-react"
import type { EntityRef } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { PreviewCard, PreviewCardContent, PreviewCardTrigger } from "@audit/ui/preview-card.tsx"
import { entityRefQuery } from "@audit/web-core/docs/queries"
import { entityHref } from "@audit/web-core/entity-links"
import { EntityContextMenu } from "../actions/entity-menu.tsx"
import { useLinkedEntityScope } from "../../lib/realtime.ts"
import { WikilinkScopeContext } from "./wikilink-scope.ts"

interface EntityChipProps {
  readonly id: EntityId
  /** Type stored in the mention node; used until the live reference loads. */
  readonly type: string
  /** Label stored in the mention node. */
  readonly label: string
}

/** The icon of each entity type a chip shows. */
export const ICON_BY_TYPE: Readonly<Record<string, LucideIcon>> = {
  task: CircleCheck,
  project: FolderKanban,
  board: FolderKanban,
  channel: Hash,
  message: MessageSquare,
  event: Calendar,
  user: AtSign,
}

/**
 * Mention or wikilink chip. Resolves the entity live: a link when it has a page, a
 * lock when restricted, a struck-through label when deleted. Right-click (and Shift+F10)
 * opens the entity actions.
 */
export function EntityChip({ id, type, label }: EntityChipProps) {
  const { t } = useLingui()
  const ref = useQuery(entityRefQuery(id))
  useLinkedEntityScope(ref.data, useContext(WikilinkScopeContext).docId !== null)

  if (ref.isPending) return <span className="text-fg-muted">@{label}</span>
  if (ref.data === null || ref.data === undefined) {
    return <span className="text-fg-muted">@{label}</span>
  }
  const data: EntityRef = ref.data

  if (data.restricted) {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-recessed px-1.5 text-fg-muted">
        <Lock aria-hidden className="size-3" />
        {t`Restricted item`}
      </span>
    )
  }
  if (data.deleted) {
    return <span className="text-fg-muted line-through">@{label}</span>
  }

  const Icon = ICON_BY_TYPE[data.type ?? type] ?? FileText
  const title = data.title ?? data.key ?? label
  const href = entityHref(data)
  const content = (
    <>
      <Icon aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{title}</span>
    </>
  )
  if (href === undefined) {
    return (
      <span className="inline-flex max-w-full items-center gap-1 rounded bg-accent/10 px-1.5 font-medium text-link">
        {content}
      </span>
    )
  }

  return (
    <EntityContextMenu target={{ kind: "entity", ref: data }}>
      <span className="inline-flex max-w-full" onContextMenu={(event) => event.stopPropagation()}>
        <PreviewCard>
          <PreviewCardTrigger
            render={
              <Link
                to={href}
                className="inline-flex max-w-full items-center gap-1 rounded bg-accent/10 px-1.5 font-medium text-link underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
              />
            }
          >
            {content}
          </PreviewCardTrigger>
          <PreviewCardContent className="w-72 text-sm">
            <p className="text-xs text-fg-muted">{data.type ?? type}</p>
            <p className="font-medium">{title}</p>
            {data.key !== undefined ? (
              <p className="font-mono text-xs text-fg-muted">{data.key}</p>
            ) : null}
            {data.projectKey !== undefined ? (
              <p className="text-xs text-fg-muted">{data.projectKey}</p>
            ) : null}
          </PreviewCardContent>
        </PreviewCard>
      </span>
    </EntityContextMenu>
  )
}
