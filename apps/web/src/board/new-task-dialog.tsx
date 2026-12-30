import type { Member } from "@audit/domain/identity/schema"
import type { ColumnId, UserId } from "@audit/domain/ids"
import type { BoardView, Priority } from "@audit/domain/tasks/schema"
import { Button } from "@audit/kit/button"
import { DateField } from "@audit/kit/date"
import { Dialog } from "@audit/kit/dialog"
import { Field, Textarea } from "@audit/kit/field"
import { Select } from "@audit/kit/select"
import { callApi } from "@audit/web-core/api"
import { formatLongDay } from "@audit/web-core/time"
import { i18n } from "@audit/web-core/i18n"
import { fromDayString } from "@audit/web-core/tasks/dates"
import { priorityNames } from "@audit/web-core/tasks/labels"
import { PRIORITY_ORDER } from "@audit/web-core/tasks/search"
import { serverMessage } from "@audit/web-core/errors"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import type { TaskCard } from "@audit/domain/tasks/schema"
import { createEffect, createSignal, createUniqueId, on, onMount, Show } from "solid-js"

/**
 * "New task": a title (Enter creates it), and where and for whom: status, assignee, priority, due
 * date. Short on purpose; everything else is edited on the task once it exists. It opens in the
 * title; a submit without one goes back there, so its error is read.
 */
export const NewTaskDialog = (props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  boardId: BoardView["boardId"]
  columns: BoardView["columns"]
  members: ReadonlyArray<Member>
  /** The column it goes to unless changed (the first one by default). */
  columnId?: string
  /** The task was created (the board shows it). */
  onCreated?: (task: TaskCard) => void
  /** Offline, Create waits: everything else stays usable. */
  online: boolean
  /** Who a new task is for unless changed (My tasks: the person, or it would never show there). */
  assignee?: string
  /**
   * Where projects mix (My tasks): the project it goes to, first. `boardId` and `columns` follow
   * the choice; until one is made there are none.
   */
  project?: {
    readonly value: string
    readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>
    readonly onChange: (projectId: string) => void
  }
}) => {
  const queryClient = useQueryClient()
  const formId = createUniqueId()
  let titleField: HTMLTextAreaElement | undefined
  let dueField: HTMLDivElement | undefined
  /** The typed due date is a date (or empty). */
  const [dueValid, setDueValid] = createSignal(true)
  const [title, setTitle] = createSignal("")
  const [column, setColumn] = createSignal("")
  const [assignee, setAssignee] = createSignal("")
  const [priority, setPriority] = createSignal<Priority>("none")
  const [due, setDue] = createSignal("")
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [projectError, setProjectError] = createSignal<string>()
  let projectField: HTMLDivElement | undefined

  // What was typed stays until the task is created: closing (Escape, Cancel, a dropped connection)
  // and opening again finds it as it was. An empty dialog opens in the column it is opened for;
  // a refetch of the board while it is open (new columns, someone's change) leaves it alone.
  /** The last opening created its task: the next one starts empty. */
  let created = false
  const clear = () => {
    setTitle("")
    setAssignee(props.assignee ?? "")
    setPriority("none")
    setDue("")
    setDueValid(true)
  }
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (!open) return
        if (created) {
          created = false
          clear()
        }
        setError(undefined)
        setProjectError(undefined)
        if (title() === "") {
          setColumn(props.columnId ?? props.columns[0]?.id ?? "")
          setAssignee(props.assignee ?? "")
        }
      },
    ),
  )

  // Another project has other columns: its first one, unless the caller names one.
  createEffect(
    on(
      () => props.columns,
      (columns) => {
        if (!columns.some((candidate) => candidate.id === column()))
          setColumn(props.columnId ?? columns[0]?.id ?? "")
      },
    ),
  )

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    if (props.project !== undefined && props.project.value === "") {
      setProjectError(t`Choose a project for the task.`)
      projectField?.querySelector<HTMLElement>("button, input")?.focus()
      return
    }
    const name = title().trim()
    if (name === "") {
      setError(t`Give the task a title.`)
      titleField?.focus()
      return
    }
    // A due date that is not one creates nothing: the field shows why, and focus goes there.
    if (!dueValid()) {
      dueField?.querySelector("input")?.focus()
      return
    }
    // Offline nothing is sent; the dialog and what is in it stay.
    if (!props.online) return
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
      // Closed as soon as the task exists, what was typed still in it: it is cleared on the next
      // opening, never while seen. The page says it was added (a notice with Open, or the card
      // shown), once, when the board has it.
      created = true
      setPending(false)
      props.onOpenChange(false)
      await queryClient.invalidateQueries({ queryKey: ["board", props.boardId, "view"] })
      props.onCreated?.(task)
    } catch (caught) {
      setError(serverMessage(caught) ?? t`Could not create the task. Try again.`)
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
      keepsDraft
      footer={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t`Cancel`}</Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            loading={pending()}
            disabled={!props.online}
          >
            {t`Create task`}
          </Button>
        </>
      }
    >
      <form id={formId} class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Field label={t`Task title`} error={error()}>
          {/* One line that grows to three as a long title wraps, then scrolls; Enter creates. */}
          <Textarea
            ref={(element: HTMLTextAreaElement) => {
              titleField = element
              // The dialog focuses its first control (Close) a task after it opens; the title
              // takes focus after that.
              onMount(() => setTimeout(() => element.focus()))
            }}
            rows={1}
            class="[&_textarea]:max-h-[calc(3lh+1rem)] [&_textarea]:min-h-10 [&_textarea]:resize-none [&_textarea]:field-sizing-content pointer-coarse:[&_textarea]:min-h-11"
            dir="auto"
            value={title()}
            maxLength={300}
            autocomplete="off"
            // A title is one line: a pasted line break becomes a space.
            onInput={(event) => setTitle(event.currentTarget.value.replace(/\s*[\r\n]+\s*/g, " "))}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.isComposing) {
                event.preventDefault()
                event.currentTarget.form?.requestSubmit()
              }
            }}
          />
        </Field>
        <div class="grid gap-4 sm:grid-cols-2">
          <Show when={props.project}>
            {(project) => (
              <div ref={(element) => (projectField = element)} class="contents">
                <Select
                  label={t`Project`}
                  class="sm:col-span-2"
                  value={project().value}
                  onChange={(value) => {
                    setProjectError(undefined)
                    project().onChange(value)
                  }}
                  placeholder={t`Choose a project`}
                  options={project().options}
                  error={projectError()}
                />
              </div>
            )}
          </Show>
          <Select
            label={t`Status`}
            value={column()}
            onChange={setColumn}
            // My tasks: no project chosen yet, so no columns to offer.
            disabled={props.columns.length === 0}
            placeholder={t`Choose a project first`}
            options={props.columns.map((candidate) => ({
              value: candidate.id,
              label: candidate.name,
            }))}
          />
          <Select
            label={t`Assignee`}
            value={assignee()}
            onChange={setAssignee}
            placeholder={t`Nobody`}
            options={[
              { value: "", label: t`Nobody` },
              ...props.members
                .filter((member) => member.deactivatedAt === null)
                .map((member) => ({
                  value: member.userId,
                  label: member.displayName,
                  person: { name: member.displayName },
                })),
            ]}
          />
          <Select
            label={t`Priority`}
            value={priority()}
            onChange={(value) => setPriority(value as Priority)}
            options={PRIORITY_ORDER.map((value) => ({ value, label: priorityNames()[value] }))}
          />
          <div ref={(element) => (dueField = element)} class="contents">
            <DateField
              label={t`Due date`}
              value={due()}
              onChange={setDue}
              onValidity={setDueValid}
              placeholder={t`No due date`}
              display={(day) => formatLongDay(fromDayString(day))}
              locale={i18n.locale}
            />
          </div>
        </div>
      </form>
    </Dialog>
  )
}
