/**
 * A task's rich text: its description, edited in place, and its comments, written, edited and
 * deleted. Both read through `RichTextView`; the editor loads only once someone opens it (or points
 * at an Edit button), so reading a task never downloads it.
 */
import type { Member } from "@audit/domain/identity/schema"
import type { CommentId } from "@audit/domain/ids"
import type { Comment, RichDoc, TaskDetail } from "@audit/domain/tasks/schema"
import { Avatar } from "@audit/kit/avatar"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { ConfirmDialog } from "@audit/kit/dialog"
import { cx } from "@audit/kit/recipes.ts"
import { Skeleton } from "@audit/kit/skeleton"
import { callApi } from "@audit/web-core/api"
import { isBlankDoc } from "@audit/web-core/chat/composer"
import { draftsVersion, hasDraft } from "@audit/web-core/chat/drafts"
import { formatDateTime } from "@audit/web-core/time"
import { invalidateTask } from "@audit/web-core/tasks/queries"
import { taskDetailQuery } from "@audit/web-core/queries"
import { sameDoc, saveText, type TextBase } from "@audit/web-core/text-conflict"
import { toast } from "@audit/web-core/toast"
import { uploadFile } from "@audit/web-core/upload"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import {
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  onMount,
  Show,
  Suspense,
  Switch,
  type JSX,
} from "solid-js"
import {
  preloadEditor,
  RichTextEditor,
  RichTextScopeContext,
  RichTextView,
} from "../editor/index.ts"
import { fromStore } from "../lib/reactive.ts"
import { SectionHeading } from "./section-heading.tsx"

/**
 * Whether a draft is kept under a key, read again as drafts are kept and cleared: the editor
 * closed by a save stores its last words as it goes, and only then is the draft forgotten.
 */
const useKeptDraft = () => {
  const version = fromStore(draftsVersion)
  return (key: string) => {
    version()
    return hasDraft(key)
  }
}

/** What the editor of a task's text knows about the task. */
const taskContext = (task: TaskDetail) => ({
  project: task.projectSlug === null ? null : { id: task.projectId, slug: task.projectSlug },
  upload: (file: File) => uploadFile(file, task.id),
})

/** Holds the editor's place while it loads, at its height, so nothing below jumps. */
const EditorLoading = () => (
  <div class="flex flex-col gap-2" aria-busy="true">
    <Skeleton class="h-24 rounded-lg" />
    <span class="sr-only">{t`Loading the editor…`}</span>
  </div>
)

/** Starts loading the editor before it is asked for: on the pointer or focus of an Edit button. */
const warm = { onPointerEnter: preloadEditor, onFocus: preloadEditor }

/** A click on the text, not on a link or chip inside it, opens the editor. */
const opensEditor = (event: MouseEvent) =>
  event.button === 0 &&
  !(
    event.target instanceof Element &&
    event.target.closest("a, button, input, [data-link-chip]") !== null
  ) &&
  (window.getSelection()?.isCollapsed ?? true)

/**
 * The description: read as rich text; Edit description, a click on the text or Add a
 * description opens the editor in its place. Saving or cancelling puts focus back on the button.
 */
export const Description = (props: {
  readonly task: TaskDetail
  readonly editable: boolean
  readonly onSave: (description: RichDoc | null, from: TextBase<RichDoc | null>) => Promise<unknown>
}) => {
  const id = createUniqueId()
  const kept = useKeptDraft()
  const [editing, setEditing] = createSignal(false)
  let edit: HTMLButtonElement | undefined
  let add: HTMLButtonElement | undefined
  const blank = () => props.task.description === null || isBlankDoc(props.task.description)
  const draftKey = () => `task:${props.task.id}:description`
  const close = () => {
    setEditing(false)
    queueMicrotask(() => (blank() ? add : edit)?.focus())
  }
  return (
    <section aria-labelledby={`${id}-title`} class="flex flex-col gap-2">
      <div class="flex min-h-6.5 items-center justify-between gap-2">
        <SectionHeading id={`${id}-title`}>{t`Description`}</SectionHeading>
        <Show when={props.editable && !editing() && !blank()}>
          <Button
            ref={(element) => (edit = element)}
            size="sm"
            variant="ghost"
            {...warm}
            onClick={() => setEditing(true)}
          >
            {/* A draft kept from before (left unsaved) opens with Edit: the button says so. */}
            {kept(draftKey()) ? t`Continue editing` : t`Edit description`}
          </Button>
        </Show>
      </div>
      <Switch>
        <Match when={editing()}>
          <Suspense fallback={<EditorLoading />}>
            <RichTextEditor
              {...taskContext(props.task)}
              value={props.task.description}
              version={props.task.version}
              label={t`Description`}
              field="task"
              saveLabel={t`Save description`}
              placeholder={t`Write, or type / for blocks and @ to mention`}
              draftKey={`task:${props.task.id}:description`}
              tags
              allowEmpty
              onSave={async (doc, from) => {
                await props.onSave(isBlankDoc(doc) ? null : doc, from)
                close()
              }}
              onCancel={close}
            />
          </Suspense>
        </Match>
        <Match when={blank()}>
          <Show
            when={props.editable}
            fallback={<p class="text-base text-fg-subtle">{t`No description yet.`}</p>}
          >
            <Button
              ref={(element) => (add = element)}
              variant="ghost"
              class="justify-start text-fg-subtle"
              {...warm}
              onClick={() => setEditing(true)}
            >
              {kept(draftKey()) ? t`Continue your description…` : t`Add a description…`}
            </Button>
          </Show>
        </Match>
        <Match when={props.task.description}>
          {(doc) => (
            // The Edit description button is the keyboard's way in; a click on the text is a shortcut.
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
            <div
              class={cx(props.editable && "cursor-text")}
              onPointerEnter={props.editable ? preloadEditor : undefined}
              onClick={(event) => {
                if (props.editable && opensEditor(event)) setEditing(true)
              }}
            >
              <RichTextScopeContext.Provider
                value={{ docId: null, within: props.task.projectSlug, canResolve: false }}
              >
                <RichTextView doc={doc()} linkCards />
              </RichTextScopeContext.Provider>
            </div>
          )}
        </Match>
      </Switch>
    </section>
  )
}

/**
 * The comments, as they were written, each with its replies under it; one named in the address is
 * brought into view and marked as the one the link led to.
 */
export const Comments = (props: {
  readonly task: TaskDetail
  readonly members: ReadonlyArray<Member>
  readonly me: string | null
  /** The reader may write comments (commenter or more, project not archived). */
  readonly canComment: boolean
  readonly highlight?: string
}) => {
  const queryClient = useQueryClient()
  const [writing, setWriting] = createSignal(false)
  let write: HTMLButtonElement | undefined
  const author = (id: string) =>
    props.members.find((member) => member.userId === id)?.displayName ?? t`Someone`
  const canManage = () => props.task.myRole === "manager"
  const byId = createMemo(
    () => new Map<string, Comment>(props.task.comments.map((comment) => [comment.id, comment])),
  )
  // Threads hold ids, not comments: a refetch brings new objects for the same comments, and the
  // lists keep their items (and the focus on a button in them) as long as the ids stay. A reply
  // whose comment is gone shows on its own rather than not at all.
  const threads = createMemo(() => {
    const roots: string[] = []
    const replies = new Map<string, string[]>()
    for (const comment of props.task.comments) {
      const parent = comment.parentCommentId
      if (parent === null || !byId().has(parent)) roots.push(comment.id)
      else replies.set(parent, [...(replies.get(parent) ?? []), comment.id])
    }
    return { roots, replies }
  })
  const close = () => {
    setWriting(false)
    queueMicrotask(() => write?.focus())
  }
  const post = async (body: RichDoc) => {
    await callApi((api) =>
      api.tasks.createComment({ params: { taskId: props.task.id }, payload: { body } }),
    )
    await invalidateTask(queryClient, props.task.id)
    close()
  }
  const draftKey = () => `task:${props.task.id}:comment`
  const kept = useKeptDraft()
  /** What a comment's view reads, live: the comment as last fetched and what the reader may do. */
  const item = (id: string): CommentItemProps => {
    // A comment being removed keeps its last state until its item goes.
    let last = byId().get(id) as Comment
    const comment = () => (last = byId().get(id) ?? last)
    return {
      get task() {
        return props.task
      },
      get comment() {
        return comment()
      },
      get author() {
        return author(comment().authorId)
      },
      get own() {
        return comment().authorId === props.me
      },
      get canComment() {
        return props.canComment
      },
      // The server lets an author delete with the right to comment, anyone else as a manager;
      // both only while the project is writable, which `canComment` already says.
      get canDelete() {
        return props.canComment && (comment().authorId === props.me || canManage())
      },
      get highlighted() {
        return id === props.highlight
      },
    }
  }
  return (
    <section aria-labelledby="task-comments" class="flex flex-col gap-2">
      <SectionHeading id="task-comments">{t`Comments`}</SectionHeading>
      <Show when={props.task.comments.length === 0 && !writing()}>
        <p class="text-base text-fg-subtle">{t`No comments yet.`}</p>
      </Show>
      <Show when={threads().roots.length > 0}>
        <ol class="flex flex-col gap-3">
          <For each={threads().roots}>
            {(id) => (
              <CommentThread
                {...item(id)}
                replies={threads().replies.get(id) ?? []}
                replyProps={item}
              />
            )}
          </For>
        </ol>
      </Show>
      <Show when={props.canComment}>
        <Show
          when={writing()}
          fallback={
            <Button
              ref={(element) => (write = element)}
              variant="outline"
              class="justify-start text-fg-subtle"
              {...warm}
              onClick={() => setWriting(true)}
            >
              {kept(draftKey()) ? t`Continue your comment…` : t`Write a comment…`}
            </Button>
          }
        >
          <Suspense fallback={<EditorLoading />}>
            <RichTextEditor
              {...taskContext(props.task)}
              value={null}
              label={t`New comment`}
              field="comment"
              saveLabel={t`Post comment`}
              placeholder={t`Write a comment; @ mentions someone`}
              draftKey={draftKey()}
              compact
              onSave={post}
              onCancel={close}
            />
          </Suspense>
        </Show>
      </Show>
    </section>
  )
}

const TaskScope = (props: { readonly task: TaskDetail; readonly children: JSX.Element }) => (
  <RichTextScopeContext.Provider
    value={{ docId: null, within: props.task.projectSlug, canResolve: false }}
  >
    {props.children}
  </RichTextScopeContext.Provider>
)

interface CommentItemProps {
  readonly task: TaskDetail
  readonly comment: Comment
  readonly author: string
  readonly own: boolean
  /** The reader may write comments: reply, and edit and resolve their own. */
  readonly canComment: boolean
  readonly canDelete: boolean
  readonly highlighted: boolean
}

/**
 * A comment with its replies and, once Reply is chosen, the reply being written. A comment is
 * resolved or reopened by its author (the server lets nobody else change it); a resolved one takes
 * no new replies until it is reopened.
 */
const CommentThread = (
  props: CommentItemProps & {
    /** The ids of its replies. */
    readonly replies: ReadonlyArray<string>
    readonly replyProps: (id: string) => CommentItemProps
  },
) => {
  const queryClient = useQueryClient()
  const [replying, setReplying] = createSignal(false)
  let replyButton: HTMLButtonElement | undefined
  const close = () => {
    setReplying(false)
    queueMicrotask(() => replyButton?.focus())
  }
  const reply = async (body: RichDoc) => {
    await callApi((api) =>
      api.tasks.createComment({
        params: { taskId: props.task.id },
        payload: { body, parentCommentId: props.comment.id as CommentId },
      }),
    )
    await invalidateTask(queryClient, props.task.id)
    close()
  }
  return (
    <li class="flex flex-col gap-1">
      <CommentItem
        {...props}
        onReply={
          props.canComment && props.comment.resolvedAt === null
            ? () => setReplying(true)
            : undefined
        }
        replyRef={(element) => (replyButton = element)}
      />
      <Show when={props.replies.length > 0}>
        <ol
          aria-label={t`Replies to ${props.author}`}
          class="ms-6 flex flex-col gap-1 border-s border-line ps-2"
        >
          <For each={props.replies}>
            {(id) => (
              <li>
                <CommentItem {...props.replyProps(id)} />
              </li>
            )}
          </For>
        </ol>
      </Show>
      <Show when={replying()}>
        <div class="ms-6 ps-2">
          <Suspense fallback={<EditorLoading />}>
            <RichTextEditor
              {...taskContext(props.task)}
              value={null}
              label={t`Reply to ${props.author}`}
              field="comment"
              saveLabel={t`Post reply`}
              placeholder={t`Write a reply; @ mentions someone`}
              draftKey={`comment:${props.comment.id}:reply`}
              compact
              onSave={reply}
              onCancel={close}
            />
          </Suspense>
        </div>
      </Show>
    </li>
  )
}

/** One comment: who and when, its text, and Reply, Resolve, Edit and Delete for whoever may. */
const CommentItem = (
  props: CommentItemProps & {
    /** Offers Reply (a comment, not a reply, that is still open). */
    readonly onReply?: (() => void) | undefined
    readonly replyRef?: (element: HTMLButtonElement) => void
  },
) => {
  const queryClient = useQueryClient()
  const [editing, setEditing] = createSignal(false)
  const [deleting, setDeleting] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  let edit: HTMLButtonElement | undefined
  let resolveButton: HTMLButtonElement | undefined
  let item: HTMLDivElement | undefined
  const resolved = () => props.comment.resolvedAt !== null
  // The server lets only the author change a comment, and only with the right to comment.
  const canEdit = () => props.canComment && props.own
  // Replies follow their comment: only a comment itself is resolved.
  const canResolve = () => canEdit() && props.comment.parentCommentId === null
  onMount(() => {
    if (!props.highlighted) return
    requestAnimationFrame(() => {
      item?.scrollIntoView({ block: "center" })
      item?.focus({ preventScroll: true })
    })
  })
  const close = () => {
    setEditing(false)
    queueMicrotask(() => edit?.focus())
  }
  // Saved over the text the editing started from: a change made elsewhere is offered beside it.
  const save = async (body: RichDoc, from: TextBase<RichDoc | null>) => {
    await saveText({
      base: from,
      mine: body,
      same: sameDoc,
      send: (value, version) =>
        callApi((api) =>
          api.tasks.updateComment({
            params: { commentId: props.comment.id as CommentId },
            payload: { body: value ?? body, ...(version === undefined ? {} : { version }) },
          }),
        ),
      latest: async () => {
        const task = await queryClient.fetchQuery({
          ...taskDetailQuery(props.task.id),
          staleTime: 0,
        })
        const comment = task.comments.find((other) => other.id === props.comment.id)
        if (comment === undefined) throw new Error("The comment was deleted.")
        return { value: comment.body, version: comment.version }
      },
    })
    await invalidateTask(queryClient, props.task.id)
    close()
  }
  const setResolved = async (value: boolean) => {
    // The button is disabled while it works, which takes the focus from it: it gets it back.
    const focused = document.activeElement === resolveButton
    setBusy(true)
    try {
      await callApi((api) =>
        api.tasks.updateComment({
          params: { commentId: props.comment.id as CommentId },
          payload: { resolved: value, version: props.comment.version },
        }),
      )
      await invalidateTask(queryClient, props.task.id)
    } catch {
      toast({
        tone: "error",
        title: value ? t`Could not resolve the comment` : t`Could not reopen the comment`,
      })
    } finally {
      setBusy(false)
      if (focused) resolveButton?.focus()
    }
  }
  const remove = async () => {
    try {
      await callApi((api) => api.tasks.deleteComment({ params: { commentId: props.comment.id } }))
      await invalidateTask(queryClient, props.task.id)
    } catch {
      toast({ tone: "error", title: t`Could not delete the comment` })
    }
  }
  return (
    <div
      ref={(element) => (item = element)}
      id={`comment-${props.comment.id}`}
      role="article"
      tabIndex={-1}
      data-highlighted={props.highlighted ? "" : undefined}
      aria-label={t`Comment by ${props.author}`}
      class="flex gap-2.5 rounded-lg p-2 outline-none data-highlighted:bg-tint data-highlighted:ring-1 data-highlighted:ring-focus"
    >
      <Avatar name={props.author} size="sm" />
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <p class="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span class="font-medium text-fg-strong" dir="auto">
            {props.author}
          </span>
          <Show when={props.comment.assistedBy !== null}>
            <span class="text-xs text-fg-subtle">{t`with the assistant`}</span>
          </Show>
          <time class="text-xs text-fg-subtle" dateTime={props.comment.createdAt.toISOString()}>
            {formatDateTime(props.comment.createdAt)}
          </time>
          <Show when={props.comment.editedAt !== null}>
            <span class="text-xs text-fg-subtle">{t`(edited)`}</span>
          </Show>
          <Show when={resolved()}>
            <Badge tone="success" class="self-center">
              {t`Resolved`}
            </Badge>
          </Show>
          <Show when={props.highlighted}>
            {/* The ring alone is colour: the words say why this comment stands out. */}
            <Badge tone="info" class="self-center">
              {t`Linked comment`}
            </Badge>
          </Show>
        </p>
        <Show
          when={editing()}
          fallback={
            <TaskScope task={props.task}>
              <RichTextView doc={props.comment.body} variant="compact" linkCards />
            </TaskScope>
          }
        >
          <Suspense fallback={<EditorLoading />}>
            <RichTextEditor
              {...taskContext(props.task)}
              value={props.comment.body}
              version={props.comment.version}
              label={t`Edit comment`}
              field="comment"
              saveLabel={t`Save comment`}
              draftKey={`comment:${props.comment.id}`}
              compact
              onSave={save}
              onCancel={close}
            />
          </Suspense>
        </Show>
        <Show
          when={
            !editing() &&
            (props.onReply !== undefined || canResolve() || canEdit() || props.canDelete)
          }
        >
          {/* Pulled back by the buttons' own padding so their words line up with the text. */}
          <div class="-ms-1.5 flex flex-wrap gap-1">
            <Show when={props.onReply}>
              {(onReply) => (
                <Button
                  ref={(element) => props.replyRef?.(element)}
                  size="xs"
                  variant="ghost"
                  {...warm}
                  onClick={() => onReply()()}
                >
                  {t`Reply`}
                </Button>
              )}
            </Show>
            <Show when={canResolve()}>
              <Button
                ref={(element) => (resolveButton = element)}
                size="xs"
                variant="ghost"
                loading={busy()}
                onClick={() => void setResolved(!resolved())}
              >
                {resolved() ? t`Reopen` : t`Resolve`}
              </Button>
            </Show>
            <Show when={canEdit()}>
              <Button
                ref={(element) => (edit = element)}
                size="xs"
                variant="ghost"
                {...warm}
                onClick={() => setEditing(true)}
              >
                {t`Edit`}
              </Button>
            </Show>
            <Show when={props.canDelete}>
              <Button size="xs" variant="ghost" onClick={() => setDeleting(true)}>
                {t`Delete`}
              </Button>
            </Show>
          </div>
        </Show>
      </div>
      <ConfirmDialog
        open={deleting()}
        onOpenChange={setDeleting}
        title={t`Delete this comment?`}
        description={t`It goes for everyone who can see the task.`}
        confirmLabel={t`Delete`}
        danger
        onConfirm={remove}
      />
    </div>
  )
}
