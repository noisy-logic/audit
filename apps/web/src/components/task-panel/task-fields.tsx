import { useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useId, useState, type ReactNode } from "react"
import { Pencil, Plus } from "lucide-react"
import type { ColumnId, ProjectId } from "@audit/domain/ids"
import type { Priority, TaskDetail, UpdateTaskInput } from "@audit/domain/tasks/schema"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Checkbox } from "@audit/ui/checkbox.tsx"
import { DateField } from "@audit/ui/date-field.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "@audit/ui/popover.tsx"
import { Select } from "@audit/ui/select.tsx"
import { callApi } from "@audit/web-core/api"
import { ErrorMessage } from "../feedback.tsx"
import { labelsQuery, membersQuery } from "@audit/web-core/queries"
import type { MoveColumn } from "../actions/types.ts"
import { useBulkAction } from "../board/board-mutations.ts"
import { useTaskText } from "../list/task-labels.ts"
import { initials } from "@audit/web-core/path"
import { fromDayString, toDayString } from "@audit/web-core/tasks/dates"
import { invalidateTask } from "@audit/web-core/tasks/queries"
import { TagField } from "../tags/tag-field.tsx"

interface TaskFieldsProps {
  readonly task: TaskDetail
  readonly projectId: ProjectId
  /** The board's columns, for the status field; without them status is read-only. */
  readonly columns: ReadonlyArray<MoveColumn> | undefined
  readonly canEdit: boolean
  readonly pending: boolean
  readonly onSave: (patch: UpdateTaskInput) => void
}

/**
 * One property: its name on the left, its value or control on the right. The name sits on the
 * value's first line, so a value that wraps (several assignees) keeps its label at the top.
 */
function Property({
  label,
  htmlFor,
  children,
}: {
  readonly label: string
  readonly htmlFor?: string | undefined
  readonly children: ReactNode
}) {
  return (
    <div className="grid min-h-(--control-md) grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-x-3">
      {htmlFor === undefined ? (
        <span className="flex min-h-(--control-md) items-center text-sm text-fg-muted">
          {label}
        </span>
      ) : (
        <Label
          htmlFor={htmlFor}
          className="flex min-h-(--control-md) items-center text-sm font-normal text-fg-muted"
        >
          {label}
        </Label>
      )}
      <div className="flex min-h-(--control-md) min-w-0 items-center">{children}</div>
    </div>
  )
}

/**
 * The task's properties as one tidy column of name and value: status, priority, dates, estimate,
 * assignees, labels, then tags. Controls are disabled for people who cannot edit.
 */
export function TaskFields({
  task,
  projectId,
  columns,
  canEdit,
  pending,
  onSave,
}: TaskFieldsProps) {
  const { t } = useLingui()
  const ids = useId()
  const { priorities, categories } = useTaskText()
  const queryClient = useQueryClient()
  const move = useBulkAction(task.boardId)
  const members = useQuery(membersQuery)
  const creator = members.data?.find((member) => member.userId === task.creatorId)

  return (
    <section aria-label={t`Properties`} className="space-y-1">
      <Property label={t`Status`} htmlFor={columns === undefined ? undefined : `${ids}-status`}>
        {columns === undefined ? (
          <span className="text-base">{categories[task.columnCategory]}</span>
        ) : (
          <Select
            id={`${ids}-status`}
            value={task.columnId}
            disabled={!canEdit || move.isPending}
            className="w-full"
            onValueChange={(columnId) =>
              move
                .mutateAsync({ _tag: "move", taskIds: [task.id], columnId: columnId as ColumnId })
                .then(
                  () => invalidateTask(queryClient, task.id),
                  () => {},
                )
            }
            options={columns.map((column) => ({ value: column.id, label: column.name }))}
          />
        )}
      </Property>
      <Property label={t`Priority`} htmlFor="task-priority">
        <Select
          value={task.priority}
          disabled={!canEdit}
          onValueChange={(value) => onSave({ priority: value as Priority })}
          id="task-priority"
          className="w-full"
          options={(["none", "low", "medium", "high", "urgent"] as const).map((value) => ({
            value,
            label: priorities[value],
          }))}
        />
      </Property>
      <Property label={t`Start date`} htmlFor="task-start">
        <DateField
          id="task-start"
          clearable
          disabled={!canEdit}
          placeholder={t`None`}
          className="w-full"
          value={task.startAt === null ? "" : toDayString(task.startAt)}
          onValueChange={(value) => onSave({ startAt: value === "" ? null : fromDayString(value) })}
        />
      </Property>
      <Property label={t`Due date`} htmlFor="task-due">
        <DateField
          id="task-due"
          clearable
          disabled={!canEdit}
          placeholder={t`None`}
          className="w-full"
          value={task.dueAt === null ? "" : toDayString(task.dueAt)}
          onValueChange={(value) => onSave({ dueAt: value === "" ? null : fromDayString(value) })}
        />
      </Property>
      <EstimateField key={task.version} task={task} canEdit={canEdit} onSave={onSave} />
      <AssigneesField task={task} canEdit={canEdit} disabled={pending} onSave={onSave} />
      <LabelsField
        task={task}
        projectId={projectId}
        canEdit={canEdit}
        disabled={pending}
        onSave={onSave}
      />
      {creator !== undefined && (
        <Property label={t`Created by`}>
          <span className="text-base">{creator.displayName}</span>
        </Property>
      )}
      {move.error !== null && <ErrorMessage error={move.error} />}
      <div className="pt-3">
        <TagField
          tags={task.tags}
          canEdit={canEdit}
          disabled={pending}
          onChange={(tags) => onSave({ tags })}
        />
      </div>
    </section>
  )
}

/** Keyed by task version so the draft resets whenever the server copy changes. */
function EstimateField({
  task,
  canEdit,
  onSave,
}: {
  readonly task: TaskDetail
  readonly canEdit: boolean
  readonly onSave: (patch: UpdateTaskInput) => void
}) {
  const { t } = useLingui()
  const [draft, setDraft] = useState(task.estimate === null ? "" : String(task.estimate))
  const commit = () => {
    const next = draft.trim() === "" ? null : Number(draft)
    if (next !== null && (!Number.isInteger(next) || next < 0 || next > 1000)) {
      setDraft(task.estimate === null ? "" : String(task.estimate))
      return
    }
    if (next !== task.estimate) onSave({ estimate: next })
  }
  return (
    <Property label={t`Estimate`} htmlFor="task-estimate">
      <Input
        id="task-estimate"
        type="number"
        min={0}
        max={1000}
        step={1}
        disabled={!canEdit}
        value={draft}
        placeholder="—"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur()
        }}
      />
    </Property>
  )
}

function AssigneesField({
  task,
  canEdit,
  disabled,
  onSave,
}: {
  readonly task: TaskDetail
  readonly canEdit: boolean
  readonly disabled: boolean
  readonly onSave: (patch: UpdateTaskInput) => void
}) {
  const { t } = useLingui()
  const members = useQuery(membersQuery)
  const assigned = task.assignees.map(
    (userId) => members.data?.find((member) => member.userId === userId)?.displayName ?? userId,
  )
  return (
    <Property label={t`Assignees`}>
      <div className="flex min-w-0 flex-1 items-start gap-1.5 py-1">
        {assigned.length === 0 ? (
          <span className="min-w-0 flex-1 py-px text-base text-fg-muted">{t`No one`}</span>
        ) : (
          <ul aria-label={t`Assignees`} className="flex min-w-0 flex-1 flex-wrap gap-1.5">
            {assigned.map((name, index) => (
              <li
                key={task.assignees[index]}
                className="inline-flex h-6 items-center gap-1.5 rounded-full bg-recessed ps-0.5 pe-2 text-sm"
              >
                <Avatar className="size-5">
                  <AvatarFallback className="text-[10px]">{initials(name)}</AvatarFallback>
                </Avatar>
                {name}
              </li>
            ))}
          </ul>
        )}
        {canEdit && (
          <Popover>
            <PopoverTrigger
              disabled={disabled}
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="-my-0.5 shrink-0"
                  aria-label={t`Change assignees`}
                />
              }
            >
              <Pencil aria-hidden="true" />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 p-2" aria-label={t`Assignees`}>
              {members.isError ? (
                <ErrorMessage error={members.error} onRetry={() => void members.refetch()} />
              ) : (
                <fieldset className="max-h-72 space-y-1 overflow-y-auto">
                  <legend className="sr-only">{t`Assignees`}</legend>
                  {(members.data ?? []).map((member) => {
                    const checked = task.assignees.includes(member.userId)
                    return (
                      <div
                        key={member.userId}
                        className="flex min-h-8 items-center gap-2 rounded-md px-1.5 hover:bg-tint"
                      >
                        <Checkbox
                          id={`assignee-${member.userId}`}
                          checked={checked}
                          onCheckedChange={(next) =>
                            onSave({
                              assignees: next
                                ? [...task.assignees, member.userId]
                                : task.assignees.filter((id) => id !== member.userId),
                            })
                          }
                        />
                        <Label
                          htmlFor={`assignee-${member.userId}`}
                          className="flex-1 truncate font-normal"
                        >
                          {member.displayName}
                        </Label>
                      </div>
                    )
                  })}
                </fieldset>
              )}
            </PopoverContent>
          </Popover>
        )}
      </div>
    </Property>
  )
}

function LabelsField({
  task,
  projectId,
  canEdit,
  disabled,
  onSave,
}: {
  readonly task: TaskDetail
  readonly projectId: ProjectId
  readonly canEdit: boolean
  readonly disabled: boolean
  readonly onSave: (patch: UpdateTaskInput) => void
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const labels = useQuery(labelsQuery(projectId))
  const [name, setName] = useState("")
  const [color, setColor] = useState("#6366f1")

  const createLabel = useMutation({
    mutationFn: (input: { readonly name: string; readonly color: string }) =>
      callApi((api) =>
        api.boards.createLabel({
          params: { projectId },
          payload: { name: input.name, color: input.color },
        }),
      ),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: labelsQuery(projectId).queryKey })
      setName("")
      onSave({ labels: [...task.labels, created.id] })
    },
  })

  const assigned = (labels.data ?? []).filter((label) => task.labels.includes(label.id))
  return (
    <Property label={t`Labels`}>
      <div className="flex min-w-0 flex-1 items-start gap-1.5 py-1">
        {assigned.length === 0 ? (
          <span className="min-w-0 flex-1 py-px text-base text-fg-muted">{t`No labels`}</span>
        ) : (
          <ul aria-label={t`Assigned labels`} className="flex min-w-0 flex-1 flex-wrap gap-1.5">
            {assigned.map((label) => (
              <li
                key={label.id}
                className="inline-flex h-6 items-center gap-1.5 rounded-md border border-hairline px-2 text-sm"
              >
                <span
                  aria-hidden="true"
                  className="size-2 rounded-full"
                  style={{ backgroundColor: label.color }}
                />
                {label.name}
              </li>
            ))}
          </ul>
        )}
        {canEdit && (
          <Popover>
            <PopoverTrigger
              disabled={disabled}
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="-my-0.5 shrink-0"
                  aria-label={t`Add label`}
                />
              }
            >
              <Plus aria-hidden="true" />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-2" aria-label={t`Labels`}>
              {labels.isError ? (
                <ErrorMessage error={labels.error} onRetry={() => void labels.refetch()} />
              ) : (
                <fieldset className="max-h-56 space-y-1 overflow-y-auto">
                  <legend className="sr-only">{t`Labels`}</legend>
                  {(labels.data ?? []).map((label) => (
                    <div
                      key={label.id}
                      className="flex min-h-8 items-center gap-2 rounded-md px-1.5 hover:bg-tint"
                    >
                      <Checkbox
                        id={`label-${label.id}`}
                        checked={task.labels.includes(label.id)}
                        onCheckedChange={(next) =>
                          onSave({
                            labels: next
                              ? [...task.labels, label.id]
                              : task.labels.filter((id) => id !== label.id),
                          })
                        }
                      />
                      <span
                        aria-hidden="true"
                        className="size-2.5 rounded-full"
                        style={{ backgroundColor: label.color }}
                      />
                      <Label htmlFor={`label-${label.id}`} className="flex-1 truncate font-normal">
                        {label.name}
                      </Label>
                    </div>
                  ))}
                </fieldset>
              )}
              <form
                className="mt-2 flex items-end gap-2 border-t border-hairline pt-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  const trimmed = name.trim()
                  if (trimmed.length === 0) return
                  createLabel.mutate({ name: trimmed, color })
                }}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <Label htmlFor="new-label-name" className="text-xs">
                    {t`New label`}
                  </Label>
                  <Input
                    id="new-label-name"
                    value={name}
                    maxLength={60}
                    onChange={(event) => setName(event.target.value)}
                  />
                </div>
                <Input
                  id="new-label-color"
                  type="color"
                  aria-label={t`Label color`}
                  className="w-10 shrink-0 p-1"
                  value={color}
                  onChange={(event) => setColor(event.target.value)}
                />
                <Button type="submit" variant="outline" disabled={createLabel.isPending}>
                  {t`Create label`}
                </Button>
              </form>
              {createLabel.error !== null && <ErrorMessage error={createLabel.error} />}
            </PopoverContent>
          </Popover>
        )}
      </div>
    </Property>
  )
}
