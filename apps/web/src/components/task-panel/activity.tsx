import { useLingui } from "@lingui/react/macro"
import { Activity } from "lucide-react"
import { EmptyState } from "../feedback.tsx"
import { formatDateTime } from "@audit/web-core/format"
import { useTimeZone } from "../use-me.ts"
import type { ActivityEntry } from "@audit/domain/tasks/schema"

interface ActivitySectionProps {
  readonly entries: ReadonlyArray<ActivityEntry>
}

export function ActivitySection({ entries }: ActivitySectionProps) {
  const { t } = useLingui()
  const timeZone = useTimeZone()
  const newestFirst = [...entries].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())

  const actionLabel = (action: string): string => {
    switch (action) {
      case "task.created":
        return t`Created the task`
      case "task.updated":
        return t`Updated the task`
      case "task.moved":
        return t`Moved the task`
      case "task.deleted":
        return t`Deleted the task`
      case "task.restored":
        return t`Restored the task`
      case "comment.created":
        return t`Commented`
      case "comment.updated":
        return t`Edited a comment`
      case "comment.deleted":
        return t`Deleted a comment`
      default:
        return action
    }
  }

  return (
    <div className="space-y-3">
      {newestFirst.length === 0 && (
        <EmptyState size="sm" icon={Activity} title={t`No activity yet.`} />
      )}
      <ol className="space-y-2 text-sm">
        {newestFirst.map((entry) => (
          <li key={entry.id} className="flex flex-wrap gap-x-2 text-base">
            <span>{actionLabel(entry.action)}</span>
            <time className="text-fg-muted" dateTime={entry.createdAt.toISOString()}>
              {formatDateTime(entry.createdAt, timeZone)}
            </time>
          </li>
        ))}
      </ol>
    </div>
  )
}
