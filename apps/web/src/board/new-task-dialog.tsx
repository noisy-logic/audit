import type { Member } from "@audit/domain/identity/schema"
import type { ColumnId, UserId } from "@audit/domain/ids"
import type { BoardView, Priority } from "@audit/domain/tasks/schema"
import { Button } from "@audit/kit/button"
import { DateField } from "@audit/kit/date"
import { Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import { Select } from "@audit/kit/select"
import { announce } from "@audit/web-core/announce"
import { callApi } from "@audit/web-core/api"
import { i18n } from "@audit/web-core/i18n"
import { fromDayString } from "@audit/web-core/tasks/dates"
import { priorityNames } from "@audit/web-core/tasks/labels"
import { PRIORITY_ORDER } from "@audit/web-core/tasks/search"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { createEffect, createSignal, createUniqueId } from "solid-js"

/**
 * "New task": a title (Enter creates it), and where and for whom: column, assignee, priority, due
 * date. Short on purpose; everything else is edited on the task once it exists.
 */
export const NewTaskDialog = (props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  boardId: BoardView["boardId"]
  columns: BoardView["columns"]
  members: ReadonlyArray<Member>
  /** The column it goes to unless changed (the first one by default). */
  columnId?: string
}) => {
  const queryClient = useQueryClient()
  const formId = createUniqueId()
  const [title, setTitle] = createSignal("")
  const [column, setColumn] = createSignal("")
  const [assignee, setAssignee] = createSignal("")
  const [priority, setPriority] = createSignal<Priority>("none")
  const [due, setDue] = createSignal("")
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<string>()

  // Each opening starts empty, in the column it was opened for.
  createEffect(() => {
    if (!props.open) return
    setTitle("")
    setColumn(props.columnId ?? props.columns[0]?.id ?? "")
    setAssignee("")
    setPriority("none")
    setDue("")
    setError(undefined)
  })

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const name = title().trim()
    if (name === "") {
      setError(t`Give the task a title.`)
      return
    }
    setPending(true)
    setError(undefined)
    try {
      const task = await callApi((api) =>
        api.tasks.create({
          params: { boardId: props.boardId },
          payload: {
            title: name,
            columnId: column() as ColumnId,
            priority: priority(),
            ...(assignee() === "" ? {} : { assignees: [assignee() as UserId] }),
            ...(due() === "" ? {} : { dueAt: fromDayString(due()) }),
          },
        }),
      )
      announce(t`Added ${task.key}: ${task.title}`)
      await queryClient.invalidateQueries({ queryKey: ["board", props.boardId, "view"] })
      props.onOpenChange(false)
    } catch {
      setError(t`Could not create the task. Try again.`)
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t`New task`}
      size="md"
      footer={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="primary" loading={pending()}>
            {t`Create task`}
          </Button>
        </>
      }
    >
      <form id={formId} class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Field label={t`Task title`} error={error()}>
          <Input
            value={title()}
            maxLength={300}
            autocomplete="off"
            onInput={(event) => setTitle(event.currentTarget.value)}
          />
        </Field>
        <div class="grid gap-4 sm:grid-cols-2">
          <Select
            label={t`Column`}
            value={column()}
            onChange={setColumn}
            options={props.columns.map((candidate) => ({
              value: candidate.id,
              label: candidate.name,
            }))}
          />
          <Select
            label={t`Assignee`}
            value={assignee()}
            onChange={setAssignee}
            options={[
              { value: "", label: t`Nobody` },
              ...props.members.map((member) => ({
                value: member.userId,
                label: member.displayName,
              })),
            ]}
          />
          <Select
            label={t`Priority`}
            value={priority()}
            onChange={(value) => setPriority(value as Priority)}
            options={PRIORITY_ORDER.map((value) => ({ value, label: priorityNames()[value] }))}
          />
          <DateField label={t`Due date`} value={due()} onChange={setDue} locale={i18n.locale} />
        </div>
      </form>
    </Dialog>
  )
}
