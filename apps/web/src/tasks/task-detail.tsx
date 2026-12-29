import type { Member } from "@audit/domain/identity/schema"
import type { ColumnId, EntityId, LabelId, TaskId, UserId } from "@audit/domain/ids"
import type { Label } from "@audit/domain/projects/schema"
import { roleAtLeast } from "@audit/domain/roles"
import { normalizeTag } from "@audit/domain/tags/schema"
import type {
  BoardView,
  Priority,
  RelationKind,
  TaskCard,
  TaskDetail,
} from "@audit/domain/tasks/schema"
import { Avatar, AvatarGroup } from "@audit/kit/avatar"
import { Badge } from "@audit/kit/badge"
import { PriorityMark } from "@audit/kit/board"
import { Button } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { DateField } from "@audit/kit/date"
import { FieldError, SearchField } from "@audit/kit/field"
import { Popover } from "@audit/kit/popover"
import {
  cx,
  field,
  fieldInput,
  iconButton,
  item,
  link,
  quietField,
  row,
} from "@audit/kit/recipes.ts"
import { MultiSelect, Select } from "@audit/kit/select"
import { callApi } from "@audit/web-core/api"
import { moveManyMutation } from "@audit/web-core/board/mutations"
import { displayTaskRef, shortTaskRef } from "@audit/domain/projects/refs"
import { taskPageHref } from "@audit/web-core/entity-links"
import { formatLongDay } from "@audit/web-core/time"
import { i18n } from "@audit/web-core/i18n"
import { keys, sessionQuery, taskListQuery } from "@audit/web-core/queries"
import { tagSuggestQuery } from "@audit/web-core/tags/queries"
import { fromDayString, toDayString } from "@audit/web-core/tasks/dates"
import { recordRecentLater } from "@audit/web-core/search"
import { priorityNames } from "@audit/web-core/tasks/labels"
import { subtasksQuery } from "@audit/web-core/tasks/queries"
import { PRIORITY_ORDER } from "@audit/web-core/tasks/search"
import {
  saveErrorMessage,
  sendTaskPatchNow,
  updateTaskMutation,
  type TaskPatch,
} from "@audit/web-core/tasks/update"
import { watchUnsentWrites } from "@audit/web-core/writes"
import { backlinksQuery } from "@audit/web-core/docs/queries"
import { errorKind } from "@audit/web-core/errors"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import Check from "lucide-solid/icons/check"
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down"
import Link2 from "lucide-solid/icons/link-horizontal"
import Plus from "lucide-solid/icons/plus"
import X from "lucide-solid/icons/x"
import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  onMount,
  Show,
  Suspense,
  useContext,
  type JSX,
} from "solid-js"
import { lazy } from "../lib/lazy.ts"
import { ComponentSections } from "../components/lazy-places.tsx"
import { useTypedQuery } from "../lib/query-signal.ts"
import { useOnline } from "../lib/reactive.ts"
import TaskActivity from "./task-activity.tsx"
import { Comments, Description } from "./task-text.tsx"
import { TaskGoneContext, unsavedTitleNotice } from "./task-loader.tsx"
import { TaskRef } from "./task-ref.tsx"
import { useOpenItem } from "../lib/open-item.ts"

export interface TaskDetailProps {
  readonly task: TaskDetail
  /**
   * The project takes changes: it is not archived. What this person may change follows from their
   * role on the task (a commenter comments, an editor edits).
   */
  readonly projectWritable: boolean
  readonly members: ReadonlyArray<Member>
  readonly labels: ReadonlyArray<Label>
  /** The columns of the task's board, for its status. */
  readonly columns: BoardView["columns"]
  /** A comment to bring into view and highlight. */
  readonly comment?: string
  /** `page`: the task's own page, properties beside the body from 1024 px. Default: a panel. */
  readonly layout?: "panel" | "page"
}

/** A part of the task's body. `bare`: nothing in it yet, so no heading; its one line invites to add the first. */
const Section = (props: {
  title: string
  end?: JSX.Element
  bare?: boolean
  children: JSX.Element
}) => (
  <section aria-label={props.bare ? props.title : undefined} class="flex flex-col gap-2">
    <Show when={!props.bare}>
      <div class="flex min-h-6.5 items-center justify-between gap-2">
        <h3 class="text-sm font-medium text-fg-subtle">{props.title}</h3>
        {props.end}
      </div>
    </Show>
    {props.children}
  </section>
)

// Loaded once something links to the task: most tasks have no backlinks, and the board pays for none.
const BacklinkList = lazy(() =>
  import("../editor/backlinks.tsx").then((module) => ({ default: module.BacklinkList })),
)

/** Docs, messages, comments and events that link to the task; nothing while none does. */
const LinkedFrom = (props: { taskId: TaskId }) => {
  const links = useQuery(() => backlinksQuery(props.taskId as EntityId))
  return (
    // Not read while pending: that would take the task off the page until the answer is in.
    <Show when={links.isSuccess && links.data.some((group) => group.items.length > 0)}>
      <Section title={t`Linked from`}>
        {/* A boundary of its own: its code comes late, and the task stays on the page meanwhile. */}
        <Suspense>
          <BacklinkList entityId={props.taskId as EntityId} empty={() => null} class="-mx-2" />
        </Suspense>
      </Section>
    </Show>
  )
}

/** Priority options with the bars the card shows. */
const priorityOptions = () =>
  PRIORITY_ORDER.map((value) => ({
    value,
    label: priorityNames()[value],
    icon: value === "none" ? undefined : () => <PriorityMark priority={value} decorative />,
  }))

/**
 * A task with every field it has, editable in place: title, status, assignees, priority, due date
 * (typed or picked), labels, tags, then the description, subtasks, links and comments. In the
 * board's side panel the properties sit above the body, one hairline between them; on the task's
 * page they move beside it from 1024 px.
 */
export const TaskDetailView = (props: TaskDetailProps) => {
  const queryClient = useQueryClient()
  const online = useOnline()
  const update = useMutation(() => updateTaskMutation(queryClient, props.task.id))
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const move = useMutation(() => moveManyMutation(queryClient, props.task.boardId))
  // Offline the fields stay as they are: a change waits for the connection (the mutation pauses
  // and the page warns before closing), it is never refused by turning the field off.
  const editable = () => props.projectWritable && roleAtLeast(props.task.myRole, "editor")
  const save = (patch: TaskPatch) => update.mutate(patch)
  const page = () => props.layout === "page"
  // Wherever it shows (its page, the board's panel, beside the inbox), an open task counts as
  // recently opened for home, the sidebar and the palette, as it did in v2.1.0.
  createEffect(() => onCleanup(recordRecentLater(queryClient, props.task.id)))
  useOpenItem(() => ({ kind: "task", id: props.task.id, title: props.task.title }))

  // A new status puts the task at the bottom of its column, as "Move to" and New task do.
  // Its own promise, not callbacks to `mutate`: those run only for the last of two quick changes.
  const moveTo = (columnId: string) => {
    const taskId = props.task.id
    void move
      .mutateAsync({ taskIds: [taskId], columnId: columnId as ColumnId })
      .catch(() => undefined)
      .finally(() => queryClient.invalidateQueries({ queryKey: keys.task(taskId) }))
  }

  return (
    <div
      class={cx(
        "flex flex-col gap-5",
        // The properties' column leaves a value 196 px beside its label: a long date ("September
        // 30, 2027") stands beside "Due date" as the other values do.
        page() &&
          "lg:grid lg:grid-cols-[minmax(0,1fr)_--spacing(80)] lg:items-start lg:gap-x-10 lg:gap-y-5",
      )}
    >
      <div class={cx("flex flex-col gap-1", page() && "lg:col-span-2")}>
        <Show when={props.task.parentNumber}>
          {(parent) => (
            <a
              href={taskPageHref({
                id: props.task.parentId ?? "",
                projectSlug: props.task.projectSlug,
                number: parent(),
              })}
              class={cx(link, "self-start text-sm font-normal text-fg-subtle")}
            >
              {t`Subtask of ${shortTaskRef(parent())}`}
            </a>
          )}
        </Show>
        <TitleField
          value={props.task.title}
          readOnly={!editable()}
          online={online()}
          onSave={(title) => update.mutateAsync({ title })}
          onLeave={(title) => sendTaskPatchNow(props.task.id, { title })}
        />
      </div>
      <div class={cx("flex flex-col gap-px", page() && "lg:col-start-2 lg:row-start-2")}>
        <Select
          label={t`Status`}
          size="row"
          readOnly={!editable()}
          value={props.task.columnId}
          onChange={(value) => {
            if (value !== props.task.columnId) moveTo(value)
          }}
          options={props.columns.map((column) => ({ value: column.id, label: column.name }))}
        />
        <Select
          label={t`Priority`}
          size="row"
          readOnly={!editable()}
          value={props.task.priority}
          onChange={(value) => save({ priority: value as Priority })}
          options={priorityOptions()}
        />
        <AssigneesField
          value={props.task.assignees}
          members={props.members}
          readOnly={!editable()}
          onChange={(assignees) => save({ assignees: assignees as Array<UserId> })}
        />
        <DateField
          label={t`Due date`}
          size="row"
          // The date in words is as wide as its text (wider with a reader's own text spacing):
          // where the row has no room for it, it takes a line of its own under its label instead
          // of being cut ("January 20, 2").
          class="[&_[data-slot=field]]:min-w-min [&_input]:min-w-fit [&_input]:field-sizing-content"
          placeholder={t`No due date`}
          display={(day) => formatLongDay(fromDayString(day))}
          readOnly={!editable()}
          value={props.task.dueAt === null ? "" : toDayString(props.task.dueAt)}
          onChange={(day) => {
            const next = day === "" ? null : fromDayString(day)
            if (next?.getTime() !== props.task.dueAt?.getTime()) save({ dueAt: next })
          }}
          locale={i18n.locale}
        />
        <Show when={props.labels.length > 0}>
          <MultiSelect
            label={t`Labels`}
            size="row"
            readOnly={!editable()}
            placeholder={t`None`}
            value={props.task.labels}
            onChange={(value) => save({ labels: value as Array<LabelId> })}
            options={props.labels.map((label) => ({ value: label.id, label: label.name }))}
          />
        </Show>
        <TagsField
          tags={props.task.tags}
          readOnly={!editable()}
          onChange={(tags) => save({ tags })}
        />
      </div>
      {/* The one rule: between the properties and the body; on the page, space does it. */}
      <div
        class={cx(
          "flex flex-col gap-6 border-t border-hairline pt-5",
          page() && "lg:col-start-1 lg:row-start-2 lg:border-t-0 lg:pt-0",
        )}
      >
        <Description
          task={props.task}
          editable={editable()}
          onSave={(description, from) => update.mutateAsync({ description, from })}
        />
        <Subtasks
          task={props.task}
          columns={props.columns}
          editable={editable()}
          online={online()}
        />
        <Links task={props.task} editable={editable() && online()} />
        <LinkedFrom taskId={props.task.id} />
        {/* Under the task's own headings, a level below its title, as its other parts. */}
        <ComponentSections
          on="task"
          id={props.task.id}
          projectId={props.task.projectId}
          frame={(section) => <Section title={section.title}>{section.children}</Section>}
        />
        <Comments
          task={props.task}
          members={props.members}
          me={session.data?.userId ?? null}
          canComment={props.projectWritable && roleAtLeast(props.task.myRole, "commenter")}
          highlight={props.comment}
        />
        {/* With the fields, not after them: a chunk of its own held the whole panel back. */}
        <TaskActivity entries={props.task.activity} members={props.members} />
      </div>
    </div>
  )
}

/** Faces shown before the rest are counted. */
const SHOWN_PEOPLE = 3

/**
 * The assignees as on the card, on one line: three faces and a count of the rest, or the one
 * person by name. A list of the members with a search field picks them.
 */
const AssigneesField = (props: {
  value: ReadonlyArray<string>
  members: ReadonlyArray<Member>
  readOnly: boolean
  onChange: (value: Array<string>) => void
}) => {
  const id = createUniqueId()
  const [open, setOpen] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const people = () =>
    props.value.map(
      (userId) =>
        props.members.find((member) => member.userId === userId)?.displayName ?? t`Someone`,
    )
  const found = () => {
    const text = query().trim().toLowerCase()
    return props.members.filter(
      (member) =>
        (member.deactivatedAt === null || props.value.includes(member.userId)) &&
        (text === "" || member.displayName.toLowerCase().includes(text)),
    )
  }
  const toggle = (userId: string) =>
    props.onChange(
      props.value.includes(userId)
        ? props.value.filter((other) => other !== userId)
        : [...props.value, userId],
    )
  /** The person the arrow keys are on; the first again whenever the search changes. */
  const [active, setActive] = createSignal(0)
  const activePerson = () => {
    const list = found()
    return list[Math.min(active(), list.length - 1)]
  }
  const summary = () => (
    <span id={`${id}-value`} class="flex min-w-0 flex-1 items-center gap-2">
      <Show
        when={people().length > 0}
        fallback={<span class="text-fg-placeholder">{t`Nobody`}</span>}
      >
        {/* One person by name; several by their faces, each named for screen readers. */}
        <span class="flex" aria-hidden={people().length === 1 ? "true" : undefined}>
          <AvatarGroup people={people().map((name) => ({ name }))} max={SHOWN_PEOPLE} size="xs" />
        </span>
        <Show when={people().length === 1}>
          <span class="truncate" dir="auto">
            {people()[0]}
          </span>
        </Show>
      </Show>
    </span>
  )
  return (
    <div class={row.root}>
      <span id={`${id}-label`} class={row.label}>
        {t`Assignees`}
      </span>
      <Show
        when={!props.readOnly}
        fallback={
          <div data-slot="field" data-readonly="" class={field("row")}>
            {summary()}
          </div>
        }
      >
        <Popover
          open={open()}
          onOpenChange={(next) => {
            setOpen(next)
            if (!next) setQuery("")
          }}
          placement="bottom-start"
          label={t`Assignees`}
          class="w-72"
          trigger={(trigger) => (
            <button
              {...trigger}
              type="button"
              data-slot="field"
              aria-labelledby={`${id}-label ${id}-value`}
              class={cx(field("row"), "cursor-default justify-between text-start")}
            >
              {summary()}
              <ChevronsUpDown size={14} aria-hidden="true" class="shrink-0 text-fg-subtle" />
            </button>
          )}
        >
          <div class="flex flex-col gap-2">
            {/* The field keeps focus: arrows move through the people, Enter adds or removes the
                one they are on (the only one left, after typing). */}
            <SearchField
              size="sm"
              value={query()}
              onValueChange={(text) => {
                setQuery(text)
                setActive(0)
              }}
              role="combobox"
              aria-expanded="true"
              aria-controls={`${id}-people`}
              aria-autocomplete="list"
              aria-activedescendant={
                activePerson() === undefined ? undefined : `${id}-${activePerson()!.userId}`
              }
              aria-label={t`Find a person`}
              placeholder={t`Find a person`}
              onKeyDown={(event) => {
                const count = found().length
                if (count === 0) return
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault()
                  const step = event.key === "ArrowDown" ? 1 : -1
                  setActive((at) => (Math.min(at, count - 1) + step + count) % count)
                  document
                    .getElementById(`${id}-${activePerson()!.userId}`)
                    ?.scrollIntoView({ block: "nearest" })
                } else if (event.key === "Enter" && !event.isComposing) {
                  event.preventDefault()
                  toggle(activePerson()!.userId)
                }
              }}
            />
            <div
              id={`${id}-people`}
              role="listbox"
              aria-multiselectable="true"
              aria-label={t`People`}
              class="flex max-h-60 flex-col overflow-y-auto"
            >
              <For
                each={found()}
                fallback={
                  <p class="px-2 py-3 text-center text-sm text-fg-subtle">{t`Nobody found.`}</p>
                }
              >
                {(member, index) => {
                  const chosen = () => props.value.includes(member.userId)
                  return (
                    // Options are reached from the field (aria-activedescendant), so they take neither focus nor keys.
                    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus
                    <div
                      id={`${id}-${member.userId}`}
                      role="option"
                      aria-selected={chosen()}
                      data-highlighted={activePerson()?.userId === member.userId ? "" : undefined}
                      class={item}
                      onPointerMove={() => setActive(index())}
                      // The field keeps focus, so the keys go on working after a click.
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => toggle(member.userId)}
                    >
                      <span
                        class={cx(
                          "flex size-4 shrink-0 items-center justify-center rounded-sm ring-1 ring-inset forced-colors:border",
                          chosen() ? "bg-checked text-checked-fg ring-checked" : "ring-control",
                        )}
                      >
                        <Show when={chosen()}>
                          <Check size={12} stroke-width={3} aria-hidden="true" />
                        </Show>
                      </span>
                      <Avatar name={member.displayName} size="xs" decorative />
                      <span class="min-w-0 truncate" dir="auto">
                        {member.displayName}
                      </span>
                    </div>
                  )
                }}
              </For>
            </div>
          </div>
        </Popover>
      </Show>
    </div>
  )
}

/**
 * The title as a large field; Enter or leaving it saves, Escape puts the old title back. What is
 * typed stays until the server has it or the person throws it away: a save that fails leaves it
 * in the field with the reason beside it, offline it waits for the connection, and a panel
 * closed or a page left meanwhile sends it on the way out. A change from elsewhere (another
 * person, another tab, a refetch) never touches what is being typed: the draft follows the task
 * only while it is the title the typing started from; when the title changed elsewhere meanwhile,
 * the draft stays and the other version is offered beside it.
 */
const TitleField = (props: {
  value: string
  readOnly: boolean
  online: boolean
  onSave: (title: string) => Promise<unknown>
  /** Sends the title while the page closes: the request is on its way when this returns. */
  onLeave: (title: string) => Promise<unknown>
}) => {
  let textarea: HTMLTextAreaElement | undefined
  const [draft, setDraft] = createSignal(props.value)
  /** The task's title when the typing began; it moves only once the server has the new one. */
  let base = props.value
  /** A title saved elsewhere while this one was being typed. */
  const [theirs, setTheirs] = createSignal<string>()
  /** Why the last save of the draft failed. */
  const [failed, setFailed] = createSignal<string>()
  const titleId = createUniqueId()
  /** The title on its way to the server (waiting for the connection, too). */
  const [sending, setSending] = createSignal<string>()
  createEffect(() => {
    const value = props.value
    // The draft's own save shows in the task before the server answers: not someone else's.
    if (value === base || value === sending()) return
    if (draft() === base) {
      base = value
      setDraft(value)
      setTheirs(undefined)
    } else setTheirs(value === draft() ? undefined : value)
  })
  // The field grows with its title. A browser that sizes it to its content does so without the
  // page being laid out on each change; others measure it.
  const sizesItself = CSS.supports("field-sizing", "content")
  const fit = () => {
    if (textarea === undefined) return
    textarea.style.height = "auto"
    textarea.style.height = `${textarea.scrollHeight}px`
  }
  createEffect(() => {
    draft()
    if (!sizesItself) queueMicrotask(fit)
  })
  // The width changes too (a resized panel, a turned phone): the height follows it.
  onMount(() => {
    if (textarea === undefined || sizesItself) return
    let width = textarea.offsetWidth
    const resized = new ResizeObserver(([entry]) => {
      const next = entry?.contentBoxSize[0]?.inlineSize
      if (next === undefined || next === width) return
      width = next
      fit()
    })
    resized.observe(textarea)
    onCleanup(() => resized.disconnect())
  })
  /** Puts `title` in the field as the task's own, nothing typed over it. */
  const reset = (title: string) => {
    base = title
    setDraft(title)
    setTheirs(undefined)
    setFailed(undefined)
  }
  const unsaved = () => {
    const title = draft().trim()
    return title !== "" && title !== base && title !== sending()
  }
  const taskGone = useContext(TaskGoneContext)
  /** The field is gone (the panel closed, another task opened): a failure can no longer show here. */
  let left = false
  const commit = (send = props.onSave) => {
    const title = draft().trim()
    if (title === "") return reset(props.value)
    if (title === base || title === sending()) return
    setSending(title)
    setFailed(undefined)
    send(title).then(
      () => {
        if (sending() === title) setSending(undefined)
        // Typed on meanwhile: the newer draft stays; the saved title is the base it grew from.
        if (draft().trim() === title) reset(title)
        else base = title
      },
      (error: unknown) => {
        if (left) return offerAgain(title, send, error)
        if (sending() === title) setSending(undefined)
        // Not found: the task or its project went away, and Enter would fail the same way.
        setFailed(
          errorKind(error) === "notFound"
            ? saveErrorMessage(error)
            : `${saveErrorMessage(error)} ${t`What you typed is kept; press Enter to try again.`}`,
        )
      },
    )
  }
  // Leaving with a draft sends it: closing the panel, another task, the browser's Back, a reload
  // (`keepalive` lets that request outlive the page). Offline it cannot leave, so the browser
  // asks before the page closes. A task that went away takes nothing more: the draft goes to the
  // notice in its place, and nothing of the task's own may be read now.
  onCleanup(() => {
    left = true
    if (taskGone.gone()) {
      const title = draft().trim()
      if (title !== "" && title !== base) taskGone.keepUnsent(title)
      return
    }
    if (unsaved() && !props.readOnly) commit()
  })
  onMount(() => {
    // Without asking whether the server is there: the browser cancels the page's reads as it goes,
    // which looks like a lost connection, and one really lost was warned of before this.
    const leave = () => {
      if (unsaved() && !props.readOnly) commit(props.onLeave)
    }
    window.addEventListener("pagehide", leave)
    onCleanup(() => window.removeEventListener("pagehide", leave))
    onCleanup(watchUnsentWrites(() => unsaved() && !props.online))
  })
  return (
    <div class="flex flex-col gap-1">
      <textarea
        ref={(element) => (textarea = element)}
        rows={1}
        dir="auto"
        value={draft()}
        readOnly={props.readOnly}
        aria-label={t`Title`}
        aria-invalid={failed() === undefined ? undefined : true}
        aria-describedby={failed() === undefined ? undefined : `${titleId}-error`}
        maxLength={300}
        class={cx(
          quietField,
          "-mx-2 resize-none overflow-hidden bg-transparent px-2 py-1 text-xl font-semibold text-fg-strong outline-none field-sizing-content wrap-anywhere read-only:hover:bg-transparent",
        )}
        onInput={(event) => setDraft(event.currentTarget.value)}
        onBlur={() => commit()}
        onKeyDown={(event) => {
          // Enter saves and stays in the field; Escape puts the task's title back.
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault()
            commit()
          } else if (event.key === "Escape" && draft() !== props.value) {
            event.preventDefault()
            event.stopPropagation()
            reset(props.value)
          }
        }}
      />
      <Show when={failed()}>
        {(reason) => <FieldError id={`${titleId}-error`}>{reason()}</FieldError>}
      </Show>
      <Show
        when={!props.online && (unsaved() || sending() !== undefined) && failed() === undefined}
      >
        <p role="status" class="text-sm text-fg-subtle">
          {t`Saved once the connection is back.`}
        </p>
      </Show>
      <Show when={theirs()}>
        {(other) => (
          <p role="status" class="flex flex-wrap items-baseline gap-x-2 text-sm text-fg-subtle">
            <span class="min-w-0 wrap-anywhere" dir="auto">
              {t`Changed elsewhere to “${other()}”.`}
            </span>
            <button
              type="button"
              class={link}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                reset(other())
                textarea?.focus()
              }}
            >
              {t`Use that title`}
            </button>
          </p>
        )}
      </Show>
    </div>
  )
}

/**
 * A title whose field went away before the server took it: the notice holds it, with the reason,
 * until it is saved or dismissed, and sends it again on request (not for a deleted task).
 */
const offerAgain = (
  title: string,
  send: (title: string) => Promise<unknown>,
  error: unknown,
): void =>
  toast({
    ...unsavedTitleNotice(title),
    description: saveErrorMessage(error),
    ...(errorKind(error) === "notFound"
      ? {}
      : {
          action: {
            label: t`Try again`,
            onClick: () =>
              void send(title).catch((again: unknown) => offerAgain(title, send, again)),
          },
        }),
  })

/** Tags as removable pills and a field that suggests the workspace's tags as you type. */
const TagsField = (props: {
  tags: ReadonlyArray<string>
  readOnly: boolean
  onChange: (tags: Array<string>) => void
}) => {
  const [text, setText] = createSignal("")
  const suggestions = useTypedQuery(() => ({
    ...tagSuggestQuery(text().replace(/^#/, "")),
    enabled: text().trim() !== "" && !props.readOnly,
  }))
  const listId = createUniqueId()
  const add = (raw: string) => {
    const path = normalizeTag(raw)
    if (path === null) {
      toast({ tone: "error", title: t`Tags use letters, numbers, - and /, like area/topic.` })
      return
    }
    setText("")
    if (!props.tags.includes(path)) props.onChange([...props.tags, path])
  }
  return (
    // Wrapped onto more lines, the tags keep their label beside the first one.
    <div class={cx(row.root, "items-start")}>
      <label class={cx(row.label, "flex h-8.5 items-center")} for={`${listId}-input`}>
        {t`Tags`}
      </label>
      <div
        data-slot="field"
        data-readonly={props.readOnly ? "" : undefined}
        class={cx(
          field("row"),
          // On touch screens each "Remove" is a 44 px target on a line as tall, clear of the next.
          "h-auto min-h-8.5 flex-wrap gap-1 py-1 pointer-coarse:gap-x-4 pointer-coarse:py-0",
        )}
      >
        <For each={props.tags}>
          {(tag) => (
            <Badge class="gap-0.5 pe-1 pointer-coarse:my-3" title={`#${tag}`}>
              <span dir="auto" class="min-w-0 truncate">
                #{tag}
              </span>
              <Show when={!props.readOnly}>
                <button
                  type="button"
                  class={cx(
                    iconButton("ghost", "xs"),
                    // Small in its chip on touch screens too; the tap target is an invisible 44 px.
                    "size-4 rounded-full pointer-coarse:min-h-0! pointer-coarse:min-w-0! touch-hit",
                  )}
                  aria-label={t`Remove ${tag}`}
                  onClick={() => props.onChange(props.tags.filter((other) => other !== tag))}
                >
                  <X size={10} aria-hidden="true" />
                </button>
              </Show>
            </Badge>
          )}
        </For>
        <Show when={!props.readOnly}>
          <input
            id={`${listId}-input`}
            list={listId}
            value={text()}
            placeholder={props.tags.length === 0 ? t`Add a tag` : t`Add`}
            dir="auto"
            class={cx(fieldInput, "h-6.5 min-w-24 flex-1 text-base pointer-coarse:h-11")}
            onInput={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if ((event.key === "Enter" || event.key === ",") && text().trim() !== "") {
                event.preventDefault()
                add(text())
              }
            }}
          />
          <datalist id={listId}>
            <For each={suggestions.data ?? []}>
              {(path) => <option value={path}>{path}</option>}
            </For>
          </datalist>
        </Show>
        <Show when={props.readOnly && props.tags.length === 0}>
          <span class="text-base text-fg-subtle">{t`None`}</span>
        </Show>
      </div>
    </div>
  )
}

/**
 * The task's subtasks: tasks of their own (each a card on the board), ticked when they are done,
 * and a field for the next. Offline the field keeps what is typed; Enter adds it once back.
 */
const Subtasks = (props: {
  task: TaskDetail
  columns: BoardView["columns"]
  editable: boolean
  online: boolean
}) => {
  const queryClient = useQueryClient()
  const subtasks = useQuery(() => subtasksQuery(props.task.id))
  const [text, setText] = createSignal("")
  const finished = (card: TaskCard) =>
    card.columnCategory === "done" || card.columnCategory === "canceled"
  const done = () => (subtasks.data ?? []).filter(finished).length
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["task", props.task.id] }),
      queryClient.invalidateQueries({ queryKey: ["board", props.task.boardId] }),
    ])

  const toggle = async (card: TaskCard) => {
    const target = props.columns.find((column) =>
      finished(card)
        ? column.category === "todo" || column.category === "backlog"
        : column.category === "done",
    )
    if (target === undefined) return
    try {
      await callApi((api) =>
        api.tasks.move({
          params: { taskId: card.id },
          payload: { columnId: target.id, afterTaskId: null, version: card.version },
        }),
      )
    } catch {
      toast({ tone: "error", title: t`Could not update the subtask.` })
    }
    await refresh()
  }

  const add = async () => {
    const title = text().trim()
    if (title === "" || !props.online) return
    setText("")
    try {
      await callApi((api) =>
        api.tasks.create({
          params: { boardId: props.task.boardId },
          payload: { title, parentId: props.task.id },
        }),
      )
    } catch {
      setText(title)
      toast({ tone: "error", title: t`Could not add the subtask.` })
    }
    await refresh()
  }

  const empty = () => (subtasks.data?.length ?? 0) === 0
  return (
    <Show when={props.editable || !empty()}>
      <Section
        title={t`Subtasks`}
        bare={empty()}
        end={
          <Show when={(subtasks.data?.length ?? 0) > 0}>
            <span class="text-xs text-fg-subtle tabular-nums">
              {t`${done()} of ${subtasks.data?.length ?? 0}`}
            </span>
          </Show>
        }
      >
        <ul class="flex flex-col">
          <For each={subtasks.data ?? []}>
            {(card) => (
              <li class="group/check flex min-h-8.5 items-center gap-2 rounded-md px-1 hover:bg-tint">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={finished(card)}
                  aria-label={card.title}
                  disabled={!props.editable || !props.online}
                  class={cx(
                    "flex size-4 shrink-0 items-center justify-center rounded-sm ring-1 ring-inset ring-control focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focus pointer-coarse:size-6",
                    finished(card) && "bg-checked text-checked-fg ring-checked",
                  )}
                  onClick={() => void toggle(card)}
                >
                  <Show when={finished(card)}>
                    <Check size={12} stroke-width={3} aria-hidden="true" />
                  </Show>
                </button>
                <a
                  href={taskPageHref(card)}
                  class={cx(
                    "min-w-0 flex-1 truncate rounded-sm text-base hover:underline",
                    finished(card) ? "text-fg-subtle line-through" : "text-fg",
                  )}
                >
                  {card.title}
                </a>
                <TaskRef
                  slug={card.projectSlug}
                  number={card.number}
                  within={props.task.projectSlug}
                  class="shrink-0 font-mono text-xs text-fg-subtle"
                />
              </li>
            )}
          </For>
        </ul>
        <Show when={props.editable}>
          <div
            class={cx(
              quietField,
              "flex h-8.5 items-center gap-2 px-1 text-fg-subtle focus-within:text-fg pointer-coarse:h-11",
            )}
          >
            <Plus size={16} aria-hidden="true" class="shrink-0" />
            <input
              value={text()}
              aria-label={t`Add a subtask`}
              placeholder={empty() ? t`Add a subtask` : t`Add another`}
              dir="auto"
              maxLength={300}
              class={cx(fieldInput, "text-base")}
              onInput={(event) => setText(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.isComposing) {
                  event.preventDefault()
                  void add()
                }
              }}
            />
          </div>
        </Show>
      </Section>
    </Show>
  )
}

/** How a relation reads from this task's side. */
const relationName = (kind: RelationKind, direction: "outgoing" | "incoming") =>
  kind === "relates"
    ? t`Relates to`
    : kind === "blocks"
      ? direction === "outgoing"
        ? t`Blocks`
        : t`Blocked by`
      : direction === "outgoing"
        ? t`Duplicates`
        : t`Duplicated by`

/** Links to other tasks: what this one blocks, is blocked by, duplicates or relates to. */
const Links = (props: { task: TaskDetail; editable: boolean }) => {
  const queryClient = useQueryClient()
  const [open, setOpen] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [kind, setKind] = createSignal<RelationKind>("relates")
  const found = useTypedQuery(() => ({
    ...taskListQuery(props.task.projectId, { text: query() }),
    enabled: open() && query().trim() !== "",
  }))
  const candidates = () =>
    (query().trim() === "" ? [] : (found.data?.groups ?? []))
      .flatMap((group) => group.tasks)
      .filter((card) => card.id !== props.task.id)
      .slice(0, 8)
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["task"] })

  const add = async (target: TaskCard) => {
    setOpen(false)
    setQuery("")
    try {
      await callApi((api) =>
        api.tasks.link({
          params: { taskId: props.task.id },
          payload: { targetId: target.id, kind: kind() },
        }),
      )
    } catch {
      toast({ tone: "error", title: t`Could not add the link.` })
    }
    await refresh()
  }

  const remove = async (relation: TaskDetail["relations"][number]) => {
    const [from, to] =
      relation.direction === "outgoing"
        ? [props.task.id, relation.targetId as string as TaskId]
        : [relation.targetId as string as TaskId, props.task.id]
    try {
      await callApi((api) =>
        api.tasks.unlink({
          params: { taskId: from },
          payload: { targetId: to, kind: relation.kind },
        }),
      )
    } catch {
      toast({ tone: "error", title: t`Could not remove the link.` })
    }
    await refresh()
  }

  const adder = () => (
    <Show when={props.editable}>
      <Popover
        open={open()}
        onOpenChange={setOpen}
        placement="bottom-end"
        label={t`Link a task`}
        class="w-80"
        trigger={(trigger) => (
          <Button
            {...trigger}
            variant="ghost"
            icon={Link2}
            class={
              empty()
                ? "h-8.5 w-full justify-start px-1 font-normal text-fg-subtle"
                : "h-6.5 px-2 text-sm"
            }
          >
            {t`Link a task`}
          </Button>
        )}
      >
        <div class="flex flex-col gap-2">
          <SegmentedControl
            label={t`Kind of link`}
            fill
            value={kind()}
            onChange={(value) => setKind(value as RelationKind)}
            options={[
              { value: "relates", label: t`Relates` },
              { value: "blocks", label: t`Blocks` },
              { value: "duplicates", label: t`Duplicates` },
            ]}
          />
          <SearchField
            size="sm"
            value={query()}
            onValueChange={setQuery}
            aria-label={t`Find a task by title or #number`}
            placeholder={t`Find a task by title or #number`}
          />
          <ul class="flex max-h-60 flex-col overflow-y-auto">
            <For
              each={candidates()}
              fallback={
                <li class="px-2 py-3 text-center text-sm text-fg-subtle">
                  {query().trim() === "" ? t`Type to find a task.` : t`No tasks found.`}
                </li>
              }
            >
              {(card) => (
                <li>
                  <button type="button" class={item} onClick={() => void add(card)}>
                    <TaskRef
                      slug={card.projectSlug}
                      number={card.number}
                      within={props.task.projectSlug}
                      class="shrink-0 font-mono text-xs text-fg-subtle"
                    />
                    <span class="min-w-0 truncate">{card.title}</span>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Popover>
    </Show>
  )
  const empty = () => props.task.relations.length === 0
  return (
    <Show when={props.editable || !empty()}>
      <Section title={t`Links`} bare={empty()} end={empty() ? undefined : adder()}>
        <Show when={!empty()} fallback={<div class="-ms-2">{adder()}</div>}>
          <ul class="flex flex-col">
            <For each={props.task.relations}>
              {(relation) => (
                <li class="flex min-h-8.5 items-center gap-2 rounded-md px-1 hover:bg-tint">
                  <span class="w-24 shrink-0 text-sm text-fg-subtle">
                    {relationName(relation.kind, relation.direction)}
                  </span>
                  <a
                    href={taskPageHref({ ...relation, id: relation.targetId })}
                    class={cx(link, "min-w-0 flex-1 truncate font-normal text-fg")}
                  >
                    <TaskRef
                      slug={relation.projectSlug}
                      number={relation.number}
                      within={props.task.projectSlug}
                      class="me-1.5 font-mono text-xs text-fg-subtle"
                    />
                    {relation.title}
                  </a>
                  <Show when={props.editable}>
                    <button
                      type="button"
                      class={iconButton("ghost", "xs")}
                      aria-label={t`Remove the link to ${displayTaskRef(relation.projectSlug, relation.number, props.task.projectSlug)}`}
                      onClick={() => void remove(relation)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Section>
    </Show>
  )
}
