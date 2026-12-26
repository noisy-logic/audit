import { useState } from "react"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { MessageSquare } from "lucide-react"
import type { DocComment } from "@audit/domain/docs/schema"
import type { RichDoc } from "@audit/domain/tasks/schema"
import type { CommentId, DocId } from "@audit/domain/ids"
import { Button } from "@audit/ui/button.tsx"
import { callApi } from "@audit/web-core/api"
import { formatDateTime } from "@audit/web-core/format"
import { membersQuery } from "@audit/web-core/queries"
import { useTimeZone } from "../use-me.ts"
import { EmptyState, ErrorMessage, LoadingRows } from "../feedback.tsx"
import { RichText } from "../rich-text/rich-text.tsx"
import { RichEditor } from "../task-panel/rich-editor.tsx"
import { emptyDoc, richText } from "@audit/web-core/tasks/rich-text"
import { commentsQuery } from "@audit/web-core/docs/queries"

/** A selection the user wants to comment on, encoded as Yjs anchors plus the quoted text. */
export interface PendingAnchor {
  readonly from: string
  readonly to: string
  readonly quote: string
}

interface CommentsPanelProps {
  readonly docId: DocId
  readonly comments: ReadonlyArray<DocComment>
  readonly loading: boolean
  readonly canComment: boolean
  readonly canManage: boolean
  readonly currentUserId: string
  readonly pending: PendingAnchor | null
  readonly onPendingDone: () => void
}

/** Whether a draft holds anything: text, a mention or a link. */
const isBlank = (doc: RichDoc) => {
  if (richText(doc).trim() !== "") return false
  const json = JSON.stringify(doc)
  return !json.includes('"type":"mention"') && !json.includes('"type":"wikilink"')
}

/**
 * Anchored comment threads with replies, resolve/reopen and delete. Comments use the shared
 * rich-text field (`@` mentions notify, `[[` links are references); old plain comments render as
 * their text.
 */
export const CommentsPanel = ({
  docId,
  comments,
  loading,
  canComment,
  canManage,
  currentUserId,
  pending,
  onPendingDone,
}: CommentsPanelProps) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const members = useQuery(membersQuery)
  const timeZone = useTimeZone()
  // Who wrote it and when, as task comments show it.
  const byline = (comment: DocComment) => (
    <header className="mb-1 flex flex-wrap items-center gap-2 text-sm">
      <span className="font-medium text-fg">
        {members.data?.find((member) => member.userId === comment.authorId)?.displayName ??
          t`Unknown user`}
      </span>
      <time className="text-fg-muted" dateTime={comment.createdAt.toISOString()}>
        {formatDateTime(comment.createdAt, timeZone)}
      </time>
      {comment.editedAt !== null && <span className="text-fg-muted">{t`(edited)`}</span>}
    </header>
  )
  const [draft, setDraft] = useState<RichDoc>(emptyDoc)
  const [replyTo, setReplyTo] = useState<CommentId | null>(null)
  const [replyDraft, setReplyDraft] = useState<RichDoc>(emptyDoc)
  // Remounts a composer after a send: the editor reads its content once.
  const [composerKey, setComposerKey] = useState(0)
  const [error, setError] = useState<unknown>(null)
  const refresh = () => queryClient.invalidateQueries({ queryKey: commentsQuery(docId).queryKey })

  const create = useMutation({
    mutationFn: (input: { readonly body: RichDoc; readonly parent: CommentId | null }) =>
      callApi((api) =>
        api.docs.createComment({
          params: { docId },
          payload: {
            body: input.body,
            anchor:
              input.parent === null && pending !== null
                ? { from: pending.from, to: pending.to, quote: pending.quote }
                : null,
            parentCommentId: input.parent,
          },
        }),
      ),
    onSuccess: (_comment, input) => {
      setError(null)
      if (input.parent === null) {
        setDraft(emptyDoc)
        onPendingDone()
      } else {
        setReplyDraft(emptyDoc)
        setReplyTo(null)
      }
      setComposerKey((value) => value + 1)
      void refresh()
    },
    onError: setError,
  })

  const update = useMutation({
    mutationFn: (comment: DocComment) =>
      callApi((api) =>
        api.docs.updateComment({
          params: { commentId: comment.id },
          payload: { resolved: comment.resolvedAt === null, version: comment.version },
        }),
      ),
    onSuccess: () => {
      setError(null)
      void refresh()
    },
    onError: setError,
  })

  const remove = useMutation({
    mutationFn: (commentId: CommentId) =>
      callApi((api) => api.docs.deleteComment({ params: { commentId } })),
    onSuccess: () => {
      setError(null)
      void refresh()
    },
    onError: setError,
  })

  if (loading) return <LoadingRows />

  const topLevel = comments.filter((comment) => comment.parentCommentId === null)
  const repliesOf = (id: CommentId) => comments.filter((comment) => comment.parentCommentId === id)

  return (
    <div className="space-y-4 pt-3">
      {error !== null && <ErrorMessage error={error} />}
      {canComment && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (!isBlank(draft)) create.mutate({ body: draft, parent: null })
          }}
        >
          {pending !== null && (
            <p className="rounded-md bg-recessed p-2 text-xs">
              <Trans>On:</Trans> <q>{pending.quote}</q>{" "}
              <button type="button" className="underline" onClick={onPendingDone}>
                <Trans>Clear</Trans>
              </button>
            </p>
          )}
          <RichEditor
            key={`new-${composerKey}`}
            value={emptyDoc}
            label={t`New comment`}
            onChange={setDraft}
          />
          <Button type="submit" size="sm" disabled={create.isPending || isBlank(draft)}>
            <Trans>Comment</Trans>
          </Button>
        </form>
      )}
      {topLevel.length === 0 && (
        <EmptyState size="sm" icon={MessageSquare} title={t`No comments yet.`} />
      )}
      <ul className="space-y-3">
        {topLevel.map((comment) => {
          const quote = comment.anchor?.["quote"]
          const resolved = comment.resolvedAt !== null
          return (
            <li
              key={comment.id}
              data-comment-id={comment.id}
              className="rounded-md border p-3 text-sm focus-visible:outline-none data-targeted:border-accent data-targeted:bg-accent/5"
            >
              {byline(comment)}
              {typeof quote === "string" && quote !== "" && (
                <q className="mb-2 block text-xs text-fg-muted">{quote}</q>
              )}
              <div className={resolved ? "text-fg-muted line-through" : undefined}>
                <RichText doc={comment.body} variant="compact" />
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {canComment && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setReplyTo(replyTo === comment.id ? null : comment.id)}
                  >
                    <Trans>Reply</Trans>
                  </Button>
                )}
                {canComment && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={update.isPending}
                    onClick={() => update.mutate(comment)}
                  >
                    {resolved ? <Trans>Reopen</Trans> : <Trans>Resolve</Trans>}
                  </Button>
                )}
                {(canManage || comment.authorId === currentUserId) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(comment.id)}
                  >
                    <Trans>Delete</Trans>
                  </Button>
                )}
              </div>
              {repliesOf(comment.id).length > 0 && (
                <ul className="mt-3 space-y-2 border-l pl-3">
                  {repliesOf(comment.id).map((reply) => (
                    <li
                      key={reply.id}
                      data-comment-id={reply.id}
                      className="rounded text-sm focus-visible:outline-none data-targeted:bg-accent/5"
                    >
                      {byline(reply)}
                      <RichText doc={reply.body} variant="compact" />
                      {(canManage || reply.authorId === currentUserId) && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="mt-1"
                          disabled={remove.isPending}
                          onClick={() => remove.mutate(reply.id)}
                        >
                          <Trans>Delete</Trans>
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {replyTo === comment.id && (
                <form
                  className="mt-3 space-y-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (!isBlank(replyDraft))
                      create.mutate({ body: replyDraft, parent: comment.id })
                  }}
                >
                  <RichEditor
                    key={`reply-${comment.id}-${composerKey}`}
                    value={emptyDoc}
                    label={t`Reply`}
                    onChange={setReplyDraft}
                  />
                  <Button type="submit" size="sm" disabled={create.isPending}>
                    <Trans>Reply</Trans>
                  </Button>
                </form>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
