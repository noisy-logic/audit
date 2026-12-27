import { useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { MessageSquare } from "lucide-react"
import type { UserId } from "@audit/domain/ids"
import type { Comment, RichDoc, TaskDetail } from "@audit/domain/tasks/schema"
import { roleAtLeast } from "@audit/domain/roles"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { callApi } from "@audit/web-core/api"
import { membersQuery } from "@audit/web-core/queries"
import { EmptyState, ErrorMessage } from "../feedback.tsx"
import { RichEditor } from "./rich-editor.tsx"
import { RichText } from "../rich-text/rich-text.tsx"
import { invalidateTask } from "@audit/web-core/tasks/queries"
import { formatDateTime } from "@audit/web-core/format"
import { useTimeZone } from "../use-me.ts"
import { emptyDoc, richText } from "@audit/web-core/tasks/rich-text"

interface CommentsSectionProps {
  readonly task: TaskDetail
  readonly currentUserId: UserId | null
  readonly canComment: boolean
  /** A comment to scroll to, highlight and focus once it is on the page. */
  readonly focusCommentId?: string | undefined
}

/** The DOM id of a comment, for `?comment=` links. */
const commentDomId = (commentId: string) => `comment-${commentId}`

/**
 * Brings `commentId` into view and focus once it is rendered: the comments arrive with the task,
 * and a comment posted a moment ago may only be in a later refetch, so it tries again whenever
 * the comments change. Each comment is brought into view once, so later refetches leave the
 * reader where they are.
 */
const useFocusComment = (commentId: string | undefined, comments: ReadonlyArray<Comment>) => {
  const done = useRef<string | null>(null)
  useEffect(() => {
    if (commentId === undefined || done.current === commentId) return
    if (!comments.some((comment) => comment.id === commentId)) return
    // After the frame, so a sheet that opens with the task has placed its own initial focus.
    const frame = requestAnimationFrame(() => {
      const element = document.getElementById(commentDomId(commentId))
      if (element === null) return
      done.current = commentId
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      element.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" })
      element.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [commentId, comments])
}

export function CommentsSection({
  task,
  currentUserId,
  canComment,
  focusCommentId,
}: CommentsSectionProps) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const members = useQuery(membersQuery)
  const [draft, setDraft] = useState<RichDoc>(emptyDoc)
  const [composerKey, setComposerKey] = useState(0)
  useFocusComment(focusCommentId, task.comments)

  const create = useMutation({
    mutationFn: (body: RichDoc) =>
      callApi((api) => api.tasks.createComment({ params: { taskId: task.id }, payload: { body } })),
    onSuccess: async () => {
      setDraft(emptyDoc)
      setComposerKey((value) => value + 1)
      await invalidateTask(queryClient, task.id)
    },
  })

  const roots = task.comments.filter((comment) => comment.parentCommentId === null)
  const repliesOf = (parentId: string) =>
    task.comments.filter((comment) => comment.parentCommentId === parentId)
  const authorName = (userId: UserId) =>
    members.data?.find((member) => member.userId === userId)?.displayName ?? t`Unknown user`
  const canManage = roleAtLeast(task.myRole, "manager")
  const isEmpty = richText(draft).trim().length === 0

  return (
    <div className="space-y-4">
      {roots.length === 0 && (
        <EmptyState size="sm" icon={MessageSquare} title={t`No comments yet.`} />
      )}
      <ul className="space-y-4">
        {roots.map((comment) => (
          <CommentThread
            key={comment.id}
            task={task}
            comment={comment}
            replies={repliesOf(comment.id)}
            authorName={authorName}
            currentUserId={currentUserId}
            canComment={canComment}
            canManage={canManage}
            highlightId={focusCommentId}
          />
        ))}
      </ul>
      {canComment && (
        <div className="space-y-2">
          <RichEditor
            key={composerKey}
            value={emptyDoc}
            label={t`New comment`}
            onChange={setDraft}
          />
          <div className="flex justify-end">
            <Button
              type="button"
              disabled={isEmpty || create.isPending}
              onClick={() => create.mutate(draft)}
            >
              {t`Post comment`}
            </Button>
          </div>
          {create.error !== null && <ErrorMessage error={create.error} />}
        </div>
      )}
    </div>
  )
}

function CommentThread({
  task,
  comment,
  replies,
  authorName,
  currentUserId,
  canComment,
  canManage,
  highlightId,
}: {
  readonly task: TaskDetail
  readonly comment: Comment
  readonly replies: ReadonlyArray<Comment>
  readonly authorName: (userId: UserId) => string
  readonly currentUserId: UserId | null
  readonly canComment: boolean
  readonly canManage: boolean
  readonly highlightId: string | undefined
}) {
  return (
    <li className="space-y-3">
      <CommentItem
        task={task}
        comment={comment}
        authorName={authorName}
        currentUserId={currentUserId}
        canComment={canComment}
        canManage={canManage}
        highlighted={comment.id === highlightId}
      />
      {replies.length > 0 && (
        <ul className="ms-6 space-y-3 border-s border-hairline ps-4">
          {replies.map((reply) => (
            <li key={reply.id}>
              <CommentItem
                task={task}
                comment={reply}
                authorName={authorName}
                currentUserId={currentUserId}
                canComment={canComment}
                canManage={canManage}
                highlighted={reply.id === highlightId}
              />
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

function CommentItem({
  task,
  comment,
  authorName,
  currentUserId,
  canComment,
  canManage,
  highlighted,
}: {
  readonly task: TaskDetail
  readonly comment: Comment
  readonly authorName: (userId: UserId) => string
  readonly currentUserId: UserId | null
  readonly canComment: boolean
  readonly canManage: boolean
  /** The comment a link points at: tinted so the eye finds it. */
  readonly highlighted: boolean
}) {
  const { t } = useLingui()
  const timeZone = useTimeZone()
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<RichDoc | null>(null)
  const [replying, setReplying] = useState<RichDoc | null>(null)
  const [replyKey, setReplyKey] = useState(0)
  const isOwn = comment.authorId === currentUserId
  const isResolved = comment.resolvedAt !== null

  const refresh = () => invalidateTask(queryClient, task.id)

  const reply = useMutation({
    mutationFn: (body: RichDoc) =>
      callApi((api) =>
        api.tasks.createComment({
          params: { taskId: task.id },
          payload: { body, parentCommentId: comment.id },
        }),
      ),
    onSuccess: async () => {
      setReplying(null)
      setReplyKey((value) => value + 1)
      await refresh()
    },
  })

  const edit = useMutation({
    mutationFn: (body: RichDoc) =>
      callApi((api) =>
        api.tasks.updateComment({
          params: { commentId: comment.id },
          payload: { body, version: comment.version },
        }),
      ),
    onSuccess: async () => {
      setEditing(null)
      await refresh()
    },
  })

  const resolve = useMutation({
    mutationFn: (resolved: boolean) =>
      callApi((api) =>
        api.tasks.updateComment({
          params: { commentId: comment.id },
          payload: { resolved, version: comment.version },
        }),
      ),
    onSuccess: refresh,
  })

  const remove = useMutation({
    mutationFn: () =>
      callApi((api) => api.tasks.deleteComment({ params: { commentId: comment.id } })),
    onSuccess: refresh,
  })

  const error = reply.error ?? edit.error ?? resolve.error ?? remove.error
  const busy = reply.isPending || edit.isPending || resolve.isPending || remove.isPending

  return (
    <article
      id={commentDomId(comment.id)}
      tabIndex={-1}
      data-highlighted={highlighted ? "" : undefined}
      aria-label={t`Comment by ${authorName(comment.authorId)}`}
      className="scroll-mt-4 space-y-2 rounded-lg data-highlighted:-m-2 data-highlighted:bg-accent/8 data-highlighted:p-2 data-highlighted:ring-1 data-highlighted:ring-accent/40"
    >
      <header className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{authorName(comment.authorId)}</span>
        <time className="text-fg-muted" dateTime={comment.createdAt.toISOString()}>
          {formatDateTime(comment.createdAt, timeZone)}
        </time>
        {comment.editedAt !== null && <span className="text-fg-muted">{t`(edited)`}</span>}
        {isResolved && <Badge variant="secondary">{t`Resolved`}</Badge>}
      </header>

      {editing === null ? (
        <RichText
          key={comment.version}
          doc={comment.body}
          variant="compact"
          className="rounded-md border border-hairline bg-surface px-3 py-2 text-base"
        />
      ) : (
        <RichEditor value={comment.body} label={t`Edit comment`} onChange={setEditing} />
      )}

      <div className="flex flex-wrap gap-2">
        {canComment && !isResolved && editing === null && comment.parentCommentId === null && (
          <Button type="button" variant="ghost" size="sm" onClick={() => setReplying(emptyDoc)}>
            {t`Reply`}
          </Button>
        )}
        {canComment && comment.parentCommentId === null && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => resolve.mutate(!isResolved)}
          >
            {isResolved ? t`Reopen` : t`Resolve`}
          </Button>
        )}
        {isOwn && editing === null && (
          <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(comment.body)}>
            {t`Edit`}
          </Button>
        )}
        {editing !== null && (
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
              {t`Cancel`}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || richText(editing).trim().length === 0}
              onClick={() => edit.mutate(editing)}
            >
              {t`Save comment`}
            </Button>
          </>
        )}
        {(isOwn || canManage) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => remove.mutate()}
          >
            {t`Delete`}
          </Button>
        )}
      </div>

      {replying !== null && (
        <div className="space-y-2">
          <RichEditor key={replyKey} value={emptyDoc} label={t`Reply`} onChange={setReplying} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setReplying(null)}>
              {t`Cancel`}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || richText(replying).trim().length === 0}
              onClick={() => reply.mutate(replying)}
            >
              {t`Post reply`}
            </Button>
          </div>
        </div>
      )}

      {error !== null && error !== undefined && <ErrorMessage error={error} />}
    </article>
  )
}
