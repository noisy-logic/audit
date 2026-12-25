import { useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { useId, useState, type FormEvent, type ReactNode } from "react"
import {
  ArrowDownUp,
  AtSign,
  CalendarArrowDown,
  CalendarArrowUp,
  CircleCheck,
  CircleDashed,
  Hash,
  Rows3,
  SignalHigh,
  Tag,
  User,
} from "lucide-react"
import type { ProjectId } from "@audit/domain/ids"
import type { ListTasksQuery } from "@audit/domain/tasks/schema"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Button } from "@audit/ui/button.tsx"
import { DateField } from "@audit/ui/date-field.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import {
  Menu,
  MenuContent,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@audit/ui/menu.tsx"
import { FilterBar, FilterOptions, type FilterDefinition } from "../filter-bar.tsx"
import { TagFilterInput } from "../tags/tag-filter.tsx"
import { labelsQuery, membersQuery } from "../../lib/queries.ts"
import { useTaskText } from "./task-labels.ts"
import { initials } from "../shell/path.ts"

type Patch = Partial<Record<keyof ListTasksQuery, unknown>>

/** Clears every filter key; sort and grouping are view settings and survive "Clear filters". */
export const CLEARED_FILTERS: Patch = {
  text: undefined,
  priority: undefined,
  category: undefined,
  labelId: undefined,
  assigneeId: undefined,
  tag: undefined,
  dueAfter: undefined,
  dueBefore: undefined,
  mentionsMe: undefined,
  completed: undefined,
}

const PRIORITY_ORDER = ["urgent", "high", "medium", "low", "none"] as const
const CATEGORY_ORDER = ["backlog", "todo", "in_progress", "done", "canceled"] as const

/** `YYYY-MM-DD` as a local calendar day, in the reader's format. */
const useDayFormat = () => {
  const { i18n } = useLingui()
  const format = new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium" })
  return (day: string) => {
    const [year, month, date] = day.split("-").map(Number)
    if (year === undefined || month === undefined || date === undefined) return day
    return format.format(new Date(year, month - 1, date))
  }
}

export interface TaskFilterBarProps {
  /** Enables the project-scoped label and assignee filters. */
  readonly projectId: ProjectId | null
  readonly query: ListTasksQuery
  /** A patch of the URL search params; `undefined` removes a key. */
  readonly onChange: (patch: Patch) => void
  /** Shows the sort menu (list). */
  readonly sorting: boolean
  /** Shows the group menu (list). */
  readonly grouping: boolean
  /** Offers "Mentions or assigned to me"; off where every task is already the caller's. */
  readonly mentions?: boolean
  /** Offers open/completed; off where every task is open. */
  readonly completion?: boolean
  /** View settings and page actions at the end of the row. */
  readonly actions?: ReactNode
}

/**
 * The task filters of board, list, calendar and My tasks on the shared `FilterBar`: search, a
 * "Filter" button that adds one, and each active filter as a chip. Every change is a patch of the
 * URL search params, so a view is shareable and survives reloads.
 */
export function TaskFilterBar({
  projectId,
  query,
  onChange,
  sorting,
  grouping,
  mentions = true,
  completion = true,
  actions,
}: TaskFilterBarProps) {
  const { t } = useLingui()
  const { priorities, categories } = useTaskText()
  const formatDay = useDayFormat()
  const labels = useQuery({
    ...labelsQuery(projectId ?? ("" as ProjectId)),
    enabled: projectId !== null,
  })
  const members = useQuery({ ...membersQuery, enabled: projectId !== null })

  const label = labels.data?.find((candidate) => candidate.id === query.labelId)
  const assignee = members.data?.find((member) => member.userId === query.assigneeId)

  const filters: FilterDefinition[] = [
    ...(projectId === null
      ? []
      : [
          {
            id: "assignee",
            label: t`Assignee`,
            icon: User,
            value:
              query.assigneeId === undefined ? undefined : (assignee?.displayName ?? t`Unknown`),
            editor: (close: () => void) => (
              <FilterOptions
                label={t`Assignee`}
                value={query.assigneeId}
                options={(members.data ?? []).map((member) => ({
                  value: member.userId,
                  label: member.displayName,
                  media: (
                    <Avatar className="size-5">
                      <AvatarFallback className="text-[10px]">
                        {initials(member.displayName)}
                      </AvatarFallback>
                    </Avatar>
                  ),
                }))}
                onPick={(value) => {
                  onChange({ assigneeId: value })
                  close()
                }}
              />
            ),
            onClear: () => onChange({ assigneeId: undefined }),
          },
          {
            id: "label",
            label: t`Label`,
            icon: Tag,
            value: query.labelId === undefined ? undefined : (label?.name ?? t`Unknown`),
            editor: (close: () => void) => (
              <FilterOptions
                label={t`Label`}
                value={query.labelId}
                options={(labels.data ?? []).map((option) => ({
                  value: option.id,
                  label: option.name,
                  media: (
                    <span
                      aria-hidden="true"
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: option.color }}
                    />
                  ),
                }))}
                onPick={(value) => {
                  onChange({ labelId: value })
                  close()
                }}
              />
            ),
            onClear: () => onChange({ labelId: undefined }),
          },
        ]),
    {
      id: "priority",
      label: t`Priority`,
      icon: SignalHigh,
      value: query.priority === undefined ? undefined : priorities[query.priority],
      editor: (close) => (
        <FilterOptions
          label={t`Priority`}
          value={query.priority}
          options={PRIORITY_ORDER.map((value) => ({ value, label: priorities[value] }))}
          onPick={(value) => {
            onChange({ priority: value })
            close()
          }}
        />
      ),
      onClear: () => onChange({ priority: undefined }),
    },
    {
      id: "status",
      label: t`Status`,
      icon: CircleDashed,
      value: query.category === undefined ? undefined : categories[query.category],
      editor: (close) => (
        <FilterOptions
          label={t`Status`}
          value={query.category}
          options={CATEGORY_ORDER.map((value) => ({ value, label: categories[value] }))}
          onPick={(value) => {
            onChange({ category: value })
            close()
          }}
        />
      ),
      onClear: () => onChange({ category: undefined }),
    },
    {
      id: "tag",
      label: t`Tag`,
      icon: Hash,
      value: query.tag === undefined ? undefined : `#${query.tag}`,
      editor: (close) => (
        <div className="p-2 [&_input]:w-full">
          <TagFilterInput
            value={query.tag}
            onChange={(tag) => {
              onChange({ tag })
              close()
            }}
          />
        </div>
      ),
      onClear: () => onChange({ tag: undefined }),
    },
    {
      id: "dueAfter",
      label: t`Due on or after`,
      icon: CalendarArrowUp,
      value: query.dueAfter === undefined ? undefined : formatDay(query.dueAfter),
      editor: (close) => (
        <DayEditor
          label={t`Due on or after`}
          value={query.dueAfter}
          onApply={(dueAfter) => {
            onChange({ dueAfter })
            close()
          }}
        />
      ),
      onClear: () => onChange({ dueAfter: undefined }),
    },
    {
      id: "dueBefore",
      label: t`Due before`,
      icon: CalendarArrowDown,
      value: query.dueBefore === undefined ? undefined : formatDay(query.dueBefore),
      editor: (close) => (
        <DayEditor
          label={t`Due before`}
          value={query.dueBefore}
          onApply={(dueBefore) => {
            onChange({ dueBefore })
            close()
          }}
        />
      ),
      onClear: () => onChange({ dueBefore: undefined }),
    },
    ...(mentions
      ? [
          {
            id: "mentions",
            label: t`Mentions or assigned to me`,
            icon: AtSign,
            value: query.mentionsMe === true ? t`Yes` : undefined,
            editor: (close: () => void) => (
              <FilterOptions
                label={t`Mentions or assigned to me`}
                value={query.mentionsMe === true ? "yes" : undefined}
                options={[{ value: "yes", label: t`Only tasks that mention or assign me` }]}
                onPick={() => {
                  onChange({ mentionsMe: true })
                  close()
                }}
              />
            ),
            onClear: () => onChange({ mentionsMe: undefined }),
          },
        ]
      : []),
    ...(completion
      ? [
          {
            id: "completion",
            label: t`Completion`,
            icon: CircleCheck,
            value:
              query.completed === undefined
                ? undefined
                : query.completed
                  ? t`Completed tasks`
                  : t`Open tasks`,
            editor: (close: () => void) => (
              <FilterOptions
                label={t`Completion`}
                value={
                  query.completed === undefined ? undefined : query.completed ? "completed" : "open"
                }
                options={[
                  { value: "open", label: t`Open tasks` },
                  { value: "completed", label: t`Completed tasks` },
                ]}
                onPick={(value) => {
                  onChange({ completed: value === "completed" })
                  close()
                }}
              />
            ),
            onClear: () => onChange({ completed: undefined }),
          },
        ]
      : []),
  ]

  return (
    <FilterBar
      label={t`Filter tasks`}
      search={{
        label: t`Search tasks`,
        value: query.text ?? "",
        onChange: (text) => onChange({ text: text === "" ? undefined : text }),
      }}
      filters={filters}
      onClear={() => onChange(CLEARED_FILTERS)}
      actions={
        sorting || grouping || actions !== undefined ? (
          <>
            {grouping && (
              <ChoiceMenu
                icon={Rows3}
                label={t`Group by`}
                value={query.groupBy ?? "none"}
                options={[
                  { value: "none", label: t`No grouping` },
                  { value: "column", label: t`Status` },
                  { value: "assignee", label: t`Assignee` },
                  { value: "priority", label: t`Priority` },
                  { value: "label", label: t`Label` },
                ]}
                onChange={(value) => onChange({ groupBy: value === "none" ? undefined : value })}
              />
            )}
            {sorting && <SortMenu query={query} onChange={onChange} />}
            {actions}
          </>
        ) : undefined
      }
    />
  )
}

function SortMenu({
  query,
  onChange,
}: {
  readonly query: ListTasksQuery
  readonly onChange: (patch: Patch) => void
}) {
  const { t } = useLingui()
  const fields = [
    { value: "position", label: t`Manual order` },
    { value: "priority", label: t`Priority` },
    { value: "dueAt", label: t`Due date` },
    { value: "updatedAt", label: t`Last updated` },
    { value: "number", label: t`Task number` },
  ]
  const sort = query.sort ?? "position"
  const dir = query.sortDir ?? "asc"
  const current = fields.find((field) => field.value === sort)?.label ?? ""
  return (
    <Menu>
      <MenuTrigger render={<Button variant="outline" aria-label={t`Sort by: ${current}`} />}>
        <ArrowDownUp aria-hidden="true" />
        <span className="max-sm:sr-only">{current}</span>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuRadioGroup value={sort} onValueChange={(value) => onChange({ sort: value })}>
          <MenuLabel>{t`Sort by`}</MenuLabel>
          {fields.map((field) => (
            <MenuRadioItem key={field.value} value={field.value}>
              {field.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuRadioGroup value={dir} onValueChange={(value) => onChange({ sortDir: value })}>
          <MenuLabel>{t`Order`}</MenuLabel>
          <MenuRadioItem value="asc">{t`Ascending`}</MenuRadioItem>
          <MenuRadioItem value="desc">{t`Descending`}</MenuRadioItem>
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  )
}

/** A button that shows a single choice and opens a menu of the others, e.g. "Group by". */
export function ChoiceMenu<T extends string>({
  icon: Icon,
  label,
  value,
  options,
  onChange,
}: {
  readonly icon: typeof Rows3
  readonly label: string
  readonly value: T
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>
  readonly onChange: (value: T) => void
}) {
  const current = options.find((option) => option.value === value)?.label ?? ""
  return (
    <Menu>
      <MenuTrigger render={<Button variant="outline" aria-label={`${label}: ${current}`} />}>
        <Icon aria-hidden="true" />
        <span className="max-sm:sr-only">{current}</span>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuRadioGroup value={value} onValueChange={(next) => onChange(next as T)}>
          <MenuLabel>{label}</MenuLabel>
          {options.map((option) => (
            <MenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  )
}

/** A date with an explicit Apply: typing a year fires `change` on every digit. */
function DayEditor({
  label,
  value,
  onApply,
}: {
  readonly label: string
  readonly value: string | undefined
  readonly onApply: (day: string | undefined) => void
}) {
  const { t } = useLingui()
  const id = useId()
  const [draft, setDraft] = useState(value ?? "")
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onApply(draft === "" ? undefined : draft)
  }
  return (
    <form className="grid gap-2 p-2" onSubmit={submit}>
      <Label htmlFor={id} className="sr-only">
        {label}
      </Label>
      <DateField id={id} clearable value={draft} onValueChange={setDraft} />
      <Button type="submit" size="sm" className="justify-self-end">
        {t`Apply`}
      </Button>
    </form>
  )
}
