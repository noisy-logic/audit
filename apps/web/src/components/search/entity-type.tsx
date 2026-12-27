import { useLingui } from "@lingui/react/macro"
import { FileText } from "lucide-react"
import type { CoreEntityType, EntityType } from "@audit/domain/entity"
import { ICON_BY_TYPE } from "../mentions/entity-chip.tsx"

/**
 * The singular, translated name of an entity type ("Task", "Doc"), for result rows and lists. A
 * component's type (`mail:thread`) reads "Item".
 */
export const useEntityTypeLabel = (): ((type: EntityType) => string) => {
  const { t } = useLingui()
  const labels: Record<CoreEntityType, string> = {
    user: t`Person`,
    team: t`Team`,
    project: t`Project`,
    board: t`Board`,
    task: t`Task`,
    doc: t`Doc`,
    comment: t`Comment`,
    channel: t`Channel`,
    message: t`Message`,
    calendar: t`Calendar`,
    event: t`Event`,
    file: t`File`,
    space: t`Space`,
    folder: t`Folder`,
  }
  const item = t`Item`
  return (type) => (Object.hasOwn(labels, type) ? labels[type as CoreEntityType] : item)
}

/** The type's icon, as entity chips show it; decorative, the type is named in text beside it. */
export function EntityTypeIcon({
  type,
  className = "size-4 shrink-0 text-fg-muted",
}: {
  readonly type: string
  readonly className?: string
}) {
  const Icon = ICON_BY_TYPE[type] ?? FileText
  return <Icon aria-hidden="true" className={className} />
}
