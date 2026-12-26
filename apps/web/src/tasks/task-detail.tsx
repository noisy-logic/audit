import type { Member } from "@audit/domain/identity/schema"
import type { ColumnId, LabelId, TaskId, UserId } from "@audit/domain/ids"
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
import { Avatar } from "@audit/kit/avatar"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { DateField } from "@audit/kit/date"
import { SearchField } from "@audit/kit/field"
import { Popover } from "@audit/kit/popover"
import { cx, fieldInput, iconButton, item, link, row } from "@audit/kit/recipes.ts"
import { MultiSelect, Select } from "@audit/kit/select"
import { callApi } from "@audit/web-core/api"
import { taskHref } from "@audit/web-core/entity-links"
import { formatDateTime, formatLongDay } from "@audit/web-core/format"
import { i18n } from "@audit/web-core/i18n"
import { keys, taskListQuery } from "@audit/web-core/queries"
import { tagSuggestQuery } from "@audit/web-core/tags/queries"
import { fromDayString, toDayString } from "@audit/web-core/tasks/dates"
import { priorityNames } from "@audit/web-core/tasks/labels"
import { subtasksQuery } from "@audit/web-core/tasks/queries"
import { PRIORITY_ORDER } from "@audit/web-core/tasks/search"
import { placeOnBoards, updateTaskMutation, type TaskPatch } from "@audit/web-core/tasks/update"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import Check from "lucide-solid/icons/check"
import Link2 from "lucide-solid/icons/link-horizontal"
import Plus from "lucide-solid/icons/plus"
import X from "lucide-solid/icons/x"
import { createEffect, createSignal, createUniqueId, For, onMount, Show, type JSX } from "solid-js"
import { useOnline } from "../lib/reactive.ts"
import { RichTextView } from "./rich-text-view.tsx"

export interface TaskDetailProps {
  readonly task: TaskDetail
  /** The project's own permission to write (an archived project is read-only). */
  readonly projectWritable: boolean
  readonly members: ReadonlyArray<Member>
  readonly labels: ReadonlyArray<Label>
  /** The columns of the task's board, for its status. */
  readonly columns: BoardView["columns"]
  /** A comment to bring into view and highlight. */
  readonly comment?: string
}

/**
 * A part of the task under a hairline. `bare`: nothing in it yet, so no heading; its one line
 * invites to add the first.
 */
const Section = (props: {
  title: string
  end?: JSX.Element
  bare?: boolean
  children: JSX.Element
}) => (
  <section
    aria-label={props.bare ? props.title : undefined}
    class="flex flex-col gap-2 border-t border-hairline pt-4"
  >
    <Show when={!props.bare}>
      <div class="flex min-h-6.5 items-center justify-between gap-2">
        <h3 class="text-sm font-medium text-fg-subtle">{props.title}</h3>
        {props.end}
      </div>
    </Show>
    {props.children}
  </section>
)

/**
 * A task with every field it has, editable in place: title, status, assignees, priority, due date
 * (typed or picked), labels, tags, checklist and links. The description and the comments are
 * shown as they are. Used by the board's side panel and by the task's own page.
 */
export const TaskDetailView = (props: TaskDetailProps) => {
  const queryClient = useQueryClient()
  const online = useOnline()
  const update = useMutation(() => updateTaskMutation(queryClient, props.task.id))
  const editable = () =>
    props.projectWritable && online() && roleAtLeast(props.task.myRole, "editor")
  const save = (patch: TaskPatch) => update.mutate(patch)

  const moveTo = async (columnId: string) => {
    try {
      const card = await callApi((api) =>
        api.tasks.move({
          params: { taskId: props.task.id },
          payload: {
            columnId: columnId as ColumnId,
            afterTaskId: null,
            version: props.task.version,
          },
        }),
      )
      placeOnBoards(queryClient, card)
      await queryClient.invalidateQueries({ queryKey: keys.task(props.task.id) })
    } catch {
      toast({ tone: "error", title: t`Could not change the status.` })
      void queryClient.invalidateQueries({ queryKey: keys.task(props.task.id) })
    }
  }

  return (
    <div class="flex flex-col gap-5">
      <TitleField
        value={props.task.title}
        readOnly={!editable()}
        onSave={(title) => save({ title })}
      />
      <div class="flex flex-col gap-px">
        <Select
          label={t`Status`}
          size="row"
          readOnly={!editable()}
          value={props.task.columnId}
          onChange={(value) => {
            if (value !== props.task.columnId) void moveTo(value)
          }}
          options={props.columns.map((column) => ({ value: column.id, label: column.name }))}
        />
        <Select
          label={t`Priority`}
          size="row"
          readOnly={!editable()}
          value={props.task.priority}
          onChange={(value) => save({ priority: value as Priority })}
          options={PRIORITY_ORDER.map((value) => ({ value, label: priorityNames()[value] }))}
        />
        <MultiSelect
          label={t`Assignees`}
          size="row"
          readOnly={!editable()}
          placeholder={t`Nobody`}
          value={props.task.assignees}
          onChange={(value) => save({ assignees: value as Array<UserId> })}
          options={props.members.map((member) => ({
            value: member.userId,
            label: member.displayName,
          }))}
        />
        <DateField
          label={t`Due date`}
          size="row"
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
      <Checklist task={props.task} columns={props.columns} editable={editable()} />
      <Links task={props.task} editable={editable()} />
      <Show
        when={props.task.description}
        fallback={
          <p class="border-t border-hairline pt-4 text-base text-fg-subtle">{t`No description yet.`}</p>
        }
      >
        {(doc) => (
          <Section title={t`Description`}>
            <RichTextView doc={doc()} />
          </Section>
        )}
      </Show>
      <Comments task={props.task} members={props.members} highlight={props.comment} />
    </div>
  )
}

/** The title as a large field; Enter or leaving it saves, Escape puts the old title back. */
const TitleField = (props: {
  value: string
  readOnly: boolean
  onSave: (title: string) => void
}) => {
  let field: HTMLTextAreaElement | undefined
  const [draft, setDraft] = createSignal(props.value)
  createEffect(() => setDraft(props.value))
  const fit = () => {
    if (field === undefined) return
    field.style.height = "auto"
    field.style.height = `${field.scrollHeight}px`
  }
  createEffect(() => {
    draft()
    queueMicrotask(fit)
  })
  const commit = () => {
    const title = draft().trim()
    if (title === "") setDraft(props.value)
    else if (title !== props.value) props.onSave(title)
  }
  return (
    <textarea
      ref={(element) => (field = element)}
      rows={1}
      value={draft()}
      readOnly={props.readOnly}
      aria-label={t`Title`}
      maxLength={300}
      class="-mx-2 resize-none overflow-hidden rounded-lg bg-transparent px-2 py-1 text-xl font-semibold text-fg-strong outline-none hover:bg-tint focus:bg-surface focus:shadow-[inset_0_0_0_1.5px_var(--focus)] read-only:hover:bg-transparent"
      onInput={(event) => setDraft(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault()
          event.currentTarget.blur()
        } else if (event.key === "Escape") {
          event.preventDefault()
          event.stopPropagation()
          setDraft(props.value)
          event.currentTarget.blur()
        }
      }}
    />
  )
}

/** Tags as removable pills and a field that suggests the workspace's tags as you type. */
const TagsField = (props: {
  tags: ReadonlyArray<string>
  readOnly: boolean
  onChange: (tags: Array<string>) => void
}) => {
  const [text, setText] = createSignal("")
  const suggestions = useQuery(() => ({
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
    <div class={row.root}>
      <label class={row.label} for={`${listId}-input`}>
        {t`Tags`}
      </label>
      <div class="flex min-h-8.5 min-w-0 flex-1 flex-wrap items-center gap-1 rounded-lg px-2.5 py-1 hover:bg-tint has-focus-visible:bg-surface">
        <For each={props.tags}>
          {(tag) => (
            <Badge class="gap-0.5 pe-1">
              #{tag}
              <Show when={!props.readOnly}>
                <button
                  type="button"
                  class={cx(iconButton("ghost", "xs"), "size-4 rounded-full")}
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
            class={cx(
              fieldInput,
              "h-6.5 min-w-24 flex-1 rounded-md px-1.5 text-sm hover:bg-tint focus:bg-surface focus:shadow-[inset_0_0_0_1.5px_var(--focus)]",
            )}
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

/** The task's checklist: its subtasks, ticked when they are done, and a field for the next. */
const Checklist = (props: {
  task: TaskDetail
  columns: BoardView["columns"]
  editable: boolean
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
      toast({ tone: "error", title: t`Could not update the checklist.` })
    }
    await refresh()
  }

  const add = async () => {
    const title = text().trim()
    if (title === "") return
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
      toast({ tone: "error", title: t`Could not add the item.` })
    }
    await refresh()
  }

  const empty = () => (subtasks.data?.length ?? 0) === 0
  return (
    <Show when={props.editable || !empty()}>
      <Section
        title={t`Checklist`}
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
                  disabled={!props.editable}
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
                  href={taskHref(card.projectKey, card.key.slice(card.key.lastIndexOf("-") + 1))}
                  class={cx(
                    "min-w-0 flex-1 truncate rounded-sm text-base hover:underline",
                    finished(card) ? "text-fg-subtle line-through" : "text-fg",
                  )}
                >
                  {card.title}
                </a>
                <span class="shrink-0 font-mono text-xs text-fg-subtle">{card.key}</span>
              </li>
            )}
          </For>
        </ul>
        <Show when={props.editable}>
          <div class="flex h-8.5 items-center gap-2 rounded-md px-1 text-fg-subtle focus-within:bg-surface focus-within:text-fg focus-within:shadow-[inset_0_0_0_1.5px_var(--focus)] hover:bg-tint">
            <Plus size={16} aria-hidden="true" class="shrink-0" />
            <input
              value={text()}
              aria-label={t`Add a checklist item`}
              placeholder={empty() ? t`Add a checklist item` : t`Add an item`}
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
  const found = useQuery(() => ({
    ...taskListQuery(props.task.projectId, { text: query() }),
    enabled: open() && query().trim() !== "",
  }))
  const candidates = () =>
    (found.data?.groups ?? [])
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
            aria-label={t`Find a task by title or key`}
            placeholder={t`Find a task by title or key`}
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
                    <span class="shrink-0 font-mono text-xs text-fg-subtle">{card.key}</span>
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
                    href={taskHref(
                      relation.key.slice(0, relation.key.lastIndexOf("-")),
                      relation.key.slice(relation.key.lastIndexOf("-") + 1),
                    )}
                    class={cx(link, "min-w-0 flex-1 truncate font-normal text-fg")}
                  >
                    <span class="me-1.5 font-mono text-xs text-fg-subtle">{relation.key}</span>
                    {relation.title}
                  </a>
                  <Show when={props.editable}>
                    <button
                      type="button"
                      class={iconButton("ghost", "xs")}
                      aria-label={t`Remove the link to ${relation.key}`}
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

/** The comments, as they were written; one named in the address is brought into view. */
const Comments = (props: {
  task: TaskDetail
  members: ReadonlyArray<Member>
  highlight?: string
}) => {
  const author = (id: string) =>
    props.members.find((member) => member.userId === id)?.displayName ?? t`Someone`
  return (
    <Section title={t`Comments`} bare={props.task.comments.length === 0}>
      <Show
        when={props.task.comments.length > 0}
        fallback={<p class="text-base text-fg-subtle">{t`No comments yet.`}</p>}
      >
        <ol class="flex flex-col gap-3">
          <For each={props.task.comments}>
            {(comment) => {
              const highlighted = () => comment.id === props.highlight
              onMount(() => {
                if (!highlighted()) return
                const element = document.getElementById(`comment-${comment.id}`)
                requestAnimationFrame(() => {
                  element?.scrollIntoView({ block: "center" })
                  element?.focus({ preventScroll: true })
                })
              })
              return (
                <li
                  id={`comment-${comment.id}`}
                  tabIndex={-1}
                  data-highlighted={highlighted() ? "" : undefined}
                  class="flex gap-2.5 rounded-lg p-2 outline-none data-highlighted:bg-tint data-highlighted:ring-1 data-highlighted:ring-focus"
                >
                  <Avatar name={author(comment.authorId)} size="sm" />
                  <div class="min-w-0 flex-1">
                    <p class="flex items-baseline gap-2 text-sm">
                      <span class="font-medium text-fg-strong">{author(comment.authorId)}</span>
                      <time
                        class="text-xs text-fg-subtle"
                        dateTime={comment.createdAt.toISOString()}
                      >
                        {formatDateTime(comment.createdAt)}
                      </time>
                    </p>
                    <RichTextView doc={comment.body} class="mt-0.5" />
                  </div>
                </li>
              )
            }}
          </For>
        </ol>
      </Show>
    </Section>
  )
}
