import { useLingui } from "@lingui/react/macro"
import type { ColumnCategory } from "@audit/domain/projects/schema"
import type { Priority } from "@audit/domain/tasks/schema"

/** Up to two initials of a person's name, for avatars without a picture. */
export const initials = (name: string) =>
  name
    .split(" ")
    .filter((part) => part.length > 0)
    .slice(0, 2)
    .map((part) => part.charAt(0))
    .join("")
    .toUpperCase()

/** Translated display names for task priorities and column categories. */
export function useTaskText() {
  const { t } = useLingui()
  const priorities: Record<Priority, string> = {
    none: t`No priority`,
    low: t`Low`,
    medium: t`Medium`,
    high: t`High`,
    urgent: t`Urgent`,
  }
  const categories: Record<ColumnCategory, string> = {
    backlog: t`Backlog`,
    todo: t`To do`,
    in_progress: t`In progress`,
    done: t`Done`,
    canceled: t`Canceled`,
  }
  return { priorities, categories }
}
