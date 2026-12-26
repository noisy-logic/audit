import { useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Schema } from "effect"
import { useState, type ReactNode } from "react"
import { Eye, Image, Link2, Lock, Paperclip, SearchX } from "lucide-react"
import { EntityId, type ProjectId, type TaskId } from "@audit/domain/ids"
import type { TaskDetail, UpdateTaskInput } from "@audit/domain/tasks/schema"
import { roleAtLeast } from "@audit/domain/roles"
import { extractLinks } from "@audit/editor/links"
import { extractMentions } from "@audit/editor/mentions"
import { Avatar, AvatarFallback } from "@audit/ui/avatar.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { callApi } from "@audit/web-core/api"
import { errorKind } from "@audit/web-core/errors"
import { EmptyState, ErrorMessage, Pending } from "../feedback.tsx"
import { useAiPageContext } from "../ai/ai-store.ts"
import { usePresence, useRealtimeScopes } from "../../lib/realtime.ts"
import { sessionQuery, taskDetailQuery } from "@audit/web-core/queries"
import { ActivitySection } from "./activity.tsx"
import { BreakDown } from "./break-down.tsx"
import { CommentsSection } from "./comments.tsx"
import { ConflictDialog } from "./conflict-dialog.tsx"
import { Description } from "./description.tsx"
import { invalidateTask } from "@audit/web-core/tasks/queries"
import { Relations } from "./relations.tsx"
import { Subtasks } from "./subtasks.tsx"
import { TaskFields } from "./task-fields.tsx"
import { useTaskUpdate } from "./use-task-update.ts"
import { BacklinksPanel } from "../docs/backlinks-panel.tsx"
import { FileAttachmentCard } from "../docs/nodes.tsx"
import { EntityChip } from "../mentions/entity-chip.tsx"
import { useRecordRecent } from "../../lib/search.ts"
import { EntityActionsButton, EntityContextMenu } from "../actions/entity-menu.tsx"
import type { MoveColumn } from "../actions/types.ts"
import { useTaskText } from "../list/task-labels.ts"
import { initials } from "@audit/web-core/path"

/** `page`: the task route, properties beside the content from 1024 px. `panel`: a side sheet. */
export type TaskPanelVariant = "page" | "panel"

interface TaskPanelProps {
  readonly projectId: ProjectId
  readonly taskId: TaskId
  /** Seed from the number lookup so the page renders without a second round trip. */
  readonly initial?: TaskDetail
  /** Board columns for the status field and "Move to"; omitted until the board has loaded. */
  readonly columns?: ReadonlyArray<MoveColumn> | undefined
  readonly variant?: TaskPanelVariant
  /** Header actions of the surrounding sheet, e.g. "Open as page" and close. */
  readonly toolbar?: ReactNode
  /** A comment to scroll to, highlight and focus (`?comment=` from the inbox or a link). */
  readonly commentId?: string | undefined
}

export function TaskPanel({
  projectId,
  taskId,
  initial,
  columns,
  variant = "page",
  toolbar,
  commentId,
}: TaskPanelProps) {
  const task = useQuery({
    ...taskDetailQuery(taskId),
    ...(initial?.id === taskId ? { initialData: initial } : {}),
  })
  useRealtimeScopes([`entity:${taskId}`])
  useRecordRecent(taskId)
  useAiPageContext(taskId)

  if (task.isError) {
    return <TaskLoadError error={task.error} onRetry={() => void task.refetch()} />
  }
  if (task.data === undefined) return <TaskSkeleton variant={variant} />
  return (
    <TaskView
      projectId={projectId}
      task={task.data}
      columns={columns}
      variant={variant}
      toolbar={toolbar}
      commentId={commentId}
    />
  )
}

/**
 * A task that did not load. A missing or forbidden task says so at once, with `action` (e.g. back
 * to the board); trying again cannot help there. Any other failure is the load-error card.
 */
export function TaskLoadError({
  error,
  onRetry,
  action,
}: {
  readonly error: unknown
  readonly onRetry: () => void
  readonly action?: ReactNode
}) {
  const { t } = useLingui()
  const kind = errorKind(error)
  if (kind === "notFound") {
    return (
      <EmptyState
        icon={SearchX}
        title={t`Task not found.`}
        description={t`It may have been deleted, or you may not have access to it.`}
        action={action}
      />
    )
  }
  if (kind === "forbidden") {
    return (
      <EmptyState
        icon={Lock}
        title={t`You do not have access to this task.`}
        description={t`Ask a project manager if you need to see it.`}
        action={action}
      />
    )
  }
  return <ErrorMessage error={error} onRetry={onRetry} />
}

/** The task's shape while it loads: header, title, description and the properties column. */
export function TaskSkeleton({ variant = "page" }: { readonly variant?: TaskPanelVariant }) {
  return (
    <Pending>
      <div aria-busy="true" className="space-y-6">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-3/4" />
        <div className={variant === "page" ? "grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]" : ""}>
          <div className="space-y-3">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-2/3" />
          </div>
          {variant === "page" && <Skeleton className="h-64 w-full max-lg:hidden" />}
        </div>
      </div>
    </Pending>
  )
}

/** A section of the task: a small heading and its content, separated by a hairline. */
function Section({
  id,
  title,
  aside,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly aside?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <section aria-labelledby={id} className="space-y-3 border-t border-hairline pt-5">
      <div className="flex items-baseline gap-2">
        <h2 id={id} className="text-base font-semibold text-fg-strong">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

function TaskView({
  projectId,
  task,
  columns,
  variant,
  toolbar,
  commentId,
}: {
  readonly projectId: ProjectId
  readonly task: TaskDetail
  readonly columns: ReadonlyArray<MoveColumn> | undefined
  readonly variant: TaskPanelVariant
  readonly toolbar: ReactNode
  readonly commentId: string | undefined
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const me = useQuery(sessionQuery)
  const viewers = usePresence(`entity:${task.id}`, task.id)
  const update = useTaskUpdate(task)
  const { categories } = useTaskText()

  const watch = useMutation({
    mutationFn: (watching: boolean) =>
      callApi((api) =>
        watching
          ? api.tasks.unwatch({ params: { taskId: task.id } })
          : api.tasks.watch({ params: { taskId: task.id } }),
      ),
    onSuccess: () => invalidateTask(queryClient, task.id),
  })

  const canEdit = roleAtLeast(task.myRole, "editor")
  const canComment = roleAtLeast(task.myRole, "commenter")
  const others = viewers.filter((viewer) => viewer.userId !== me.data?.userId)
  const save = (input: UpdateTaskInput) => update.save(input)
  const page = variant === "page"
  const Title = page ? "h1" : "h2"

  return (
    <article aria-label={task.title} className="min-w-0">
      <EntityContextMenu target={{ kind: "task", task, columns }}>
        <header className="mb-2 flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm text-fg-muted tabular-nums">{task.key}</span>
          <span className="inline-flex h-5 items-center rounded-md bg-recessed px-1.5 text-xs text-fg">
            {categories[task.columnCategory]}
          </span>
          <div className="ms-auto flex items-center gap-1">
            {others.length > 0 && (
              <ul aria-label={t`Also viewing`} className="me-1 flex -space-x-1.5">
                {others.map((viewer) => (
                  <li key={viewer.userId} title={viewer.name}>
                    <Avatar className="size-6 ring-2 ring-surface">
                      <AvatarFallback className="text-[10px]">
                        {initials(viewer.name)}
                      </AvatarFallback>
                    </Avatar>
                    <span className="sr-only">{viewer.name}</span>
                  </li>
                ))}
              </ul>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={task.watching}
              disabled={watch.isPending}
              onClick={() => watch.mutate(task.watching)}
            >
              <Eye aria-hidden="true" />
              {task.watching ? t`Watching` : t`Watch`}
            </Button>
            <EntityActionsButton
              target={{ kind: "task", task, columns }}
              label={t`Actions for ${task.key}`}
              size="icon-sm"
            />
            {toolbar}
          </div>
        </header>
      </EntityContextMenu>
      <TitleEditor
        as={Title}
        title={task.title}
        canEdit={canEdit}
        disabled={update.pending}
        onSave={(title) => save({ title })}
      />

      {update.error !== null && (
        <div className="mt-3">
          <ErrorMessage error={update.error} />
        </div>
      )}
      {update.conflict !== null && (
        <ConflictDialog
          conflict={update.conflict}
          onResolve={update.resolve}
          onDismiss={update.dismissConflict}
        />
      )}

      <div
        className={`mt-5 grid gap-x-10 gap-y-6 ${page ? "lg:grid-cols-[minmax(0,1fr)_18rem]" : ""}`}
      >
        <div className={page ? "min-w-0 lg:col-start-1" : "min-w-0"}>
          <Description task={task} canEdit={canEdit} disabled={update.pending} onSave={save} />
        </div>
        <aside
          aria-label={t`Task properties`}
          className={
            page
              ? "min-w-0 rounded-lg border border-hairline bg-surface p-3 lg:sticky lg:top-4 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start"
              : "min-w-0 rounded-lg border border-hairline bg-surface p-3"
          }
        >
          <TaskFields
            task={task}
            projectId={projectId}
            columns={columns}
            canEdit={canEdit}
            pending={update.pending}
            onSave={save}
          />
        </aside>
        <div className={`min-w-0 space-y-6 ${page ? "lg:col-start-1" : ""}`}>
          <Section
            id={`subtasks-${task.id}`}
            title={t`Subtasks`}
            aside={
              <span className="text-sm text-fg-muted tabular-nums">
                {t`${task.subtasksDone} of ${task.subtaskCount} done`}
              </span>
            }
          >
            {canEdit ? <BreakDown task={task} /> : null}
            <Subtasks task={task} canEdit={canEdit} />
          </Section>
          <Section id={`relations-${task.id}`} title={t`Relations`}>
            <Relations task={task} projectId={projectId} canEdit={canEdit} />
          </Section>
          <Section id={`references-${task.id}`} title={t`References`}>
            <References task={task} />
          </Section>
          <Section id={`backlinks-${task.id}`} title={t`Linked from`}>
            <BacklinksPanel entityId={task.id as EntityId} />
          </Section>
          <Section id={`files-${task.id}`} title={t`Files`}>
            <Files task={task} />
          </Section>
          <Section id={`comments-${task.id}`} title={t`Comments`}>
            <CommentsSection
              task={task}
              currentUserId={me.data?.userId ?? null}
              canComment={canComment}
              focusCommentId={commentId}
            />
          </Section>
          <Section id={`activity-${task.id}`} title={t`Activity`}>
            <ActivitySection entries={task.activity} />
          </Section>
        </div>
      </div>
    </article>
  )
}

/** People, docs, tasks and other entities the description mentions or links to. */
function References({ task }: { readonly task: TaskDetail }) {
  const { t } = useLingui()
  const seen = new Set<string>()
  const chips: ReactNode[] = []
  for (const mention of extractMentions(task.description)) {
    if (seen.has(mention.id) || !Schema.is(EntityId)(mention.id)) continue
    seen.add(mention.id)
    chips.push(
      <EntityChip
        key={mention.id}
        id={mention.id}
        type={mention.type}
        label={mention.snippet || mention.type}
      />,
    )
  }
  for (const link of extractLinks(task.description)) {
    const id = link.targetId
    if (id === null || seen.has(id) || !Schema.is(EntityId)(id)) continue
    seen.add(id)
    chips.push(<EntityChip key={id} id={id} type={link.targetType} label={link.title} />)
  }
  if (chips.length === 0) {
    return <EmptyState size="sm" icon={Link2} title={t`The description links to nothing yet.`} />
  }
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-2 text-base">
      {chips.map((chip, index) => (
        <li key={index}>{chip}</li>
      ))}
    </ul>
  )
}

type FileRef =
  | { readonly kind: "file"; readonly id: string; readonly name: string; readonly size: number }
  | { readonly kind: "image"; readonly src: string; readonly name: string }

/** Attachments and stored images in a rich document, in reading order. */
const filesIn = (node: unknown, into: FileRef[]): FileRef[] => {
  if (typeof node !== "object" || node === null) return into
  const record = node as { type?: unknown; attrs?: Record<string, unknown>; content?: unknown }
  const attrs = record.attrs ?? {}
  if (record.type === "fileAttachment" && typeof attrs["fileId"] === "string") {
    into.push({
      kind: "file",
      id: attrs["fileId"],
      name: typeof attrs["name"] === "string" ? attrs["name"] : "",
      size: Number(attrs["size"] ?? 0),
    })
  }
  if (
    record.type === "image" &&
    typeof attrs["src"] === "string" &&
    attrs["src"].startsWith("/files/")
  ) {
    into.push({
      kind: "image",
      src: attrs["src"],
      name: typeof attrs["alt"] === "string" ? attrs["alt"] : "",
    })
  }
  if (Array.isArray(record.content)) for (const child of record.content) filesIn(child, into)
  return into
}

/** Files attached to the description and the comments; the API has no separate list. */
function Files({ task }: { readonly task: TaskDetail }) {
  const { t } = useLingui()
  const files = [task.description, ...task.comments.map((comment) => comment.body)].reduce<
    FileRef[]
  >((all, doc) => filesIn(doc, all), [])
  if (files.length === 0) {
    return (
      <EmptyState
        size="sm"
        icon={Paperclip}
        title={t`No files yet. Attach them in the description or a comment.`}
      />
    )
  }
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {files.map((file, index) =>
        file.kind === "file" ? (
          <li key={`${file.id}-${index}`}>
            <FileAttachmentCard fileId={file.id} name={file.name} size={file.size} />
          </li>
        ) : (
          <li key={`${file.src}-${index}`}>
            <a
              href={file.src}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 rounded-md border p-2 text-sm text-link hover:underline"
            >
              <Image aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
              <span className="truncate">{file.name || t`Image`}</span>
            </a>
          </li>
        ),
      )}
    </ul>
  )
}

function TitleEditor({
  as: Heading,
  title,
  canEdit,
  disabled,
  onSave,
}: {
  readonly as: "h1" | "h2"
  readonly title: string
  readonly canEdit: boolean
  readonly disabled: boolean
  readonly onSave: (title: string) => void
}) {
  const { t } = useLingui()
  const [draft, setDraft] = useState<string | null>(null)
  if (draft === null) {
    return (
      <Heading className="text-xl/7 font-semibold break-words text-fg-strong md:text-2xl/8">
        {canEdit ? (
          <button
            type="button"
            className="-mx-1 rounded-md px-1 text-start hover:bg-tint focus-visible:outline-2 focus-visible:outline-focus"
            onClick={() => setDraft(title)}
          >
            {title}
          </button>
        ) : (
          title
        )}
      </Heading>
    )
  }
  const commit = () => {
    const next = draft.trim()
    setDraft(null)
    if (next.length > 0 && next !== title) onSave(next)
  }
  return (
    <Input
      ref={(element) => element?.focus()}
      aria-label={t`Title`}
      value={draft}
      maxLength={300}
      disabled={disabled}
      className="h-auto py-1 text-xl font-semibold md:text-2xl"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur()
        if (event.key === "Escape") setDraft(null)
      }}
    />
  )
}
