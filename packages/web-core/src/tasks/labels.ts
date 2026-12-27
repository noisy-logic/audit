import { t } from "@lingui/core/macro"
import type { ColumnCategory } from "@audit/domain/projects/schema"
import type { Priority } from "@audit/domain/tasks/schema"

/** Translated display names for task priorities, as task lists and filters show them. */
export const priorityNames = (): Readonly<Record<Priority, string>> => ({
  none: t`No priority`,
  low: t`Low`,
  medium: t`Medium`,
  high: t`High`,
  urgent: t`Urgent`,
})

/** Translated display names for column categories. */
export const categoryNames = (): Readonly<Record<ColumnCategory, string>> => ({
  backlog: t`Backlog`,
  todo: t`To do`,
  in_progress: t`In progress`,
  done: t`Done`,
  canceled: t`Canceled`,
})
