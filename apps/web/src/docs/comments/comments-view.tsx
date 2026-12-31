/**
 * A doc's comments in the side pane: comments on a selection (their text highlighted in the doc,
 * a click on either side jumping to the other), comments on the whole doc, replies, resolve and
 * reopen. A comment whose text was removed stays, marked as such.
 */
import type { DocComment } from "@audit/domain/docs/schema"
import type { CommentId, DocId } from "@audit/domain/ids"
import { roleAtLeast } from "@audit/domain/roles"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { Button } from "@audit/kit/button"
import { cx } from "@audit/kit/recipes.ts"
import { callApi } from "@audit/web-core/api"
import { commentsQuery, docQuery } from "@audit/web-core/docs/queries"
import { formatDateTime } from "@audit/web-core/time"
import { toast } from "@audit/web-core/toast"
import { membersQuery, sessionQuery } from "@audit/web-core/queries"
import { plural, t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import type { Editor } from "@tiptap/core"
import { createEffect, createMemo, createSignal, For, on, Show, type Accessor } from "solid-js"
import { Composer, RichTextView } from "../../editor/index.ts"
import {
  anchorOf,
  pendingComment,
  setPendingComment,
  setShownComment,
  shownComment,
} from "./comment-state.ts"
import { handTyping } from "./typing-hold.ts"

export interface CommentsViewProps {
  readonly docId: DocId
  readonly editor: Accessor<Editor | undefined>
  /** Changes whenever the doc's text did: highlights may have gone with it. */
  readonly revision: Accessor<number>
  /** A comment to show and focus (`?comment=`); `onCommentShown` once it is. */
  readonly comment: Accessor<string | undefined>
  readonly onCommentShown: () => void
}

/** The highlighted text of a comment in the open editor, as a range of the doc. */
const rangeOf = (editor: Editor, id: string): { from: number; to: number } | null => {
  const marks = editor.view.dom.querySelectorAll<HTMLElement>(
    `[data-comment-id="${CSS.escape(id)}"]`,
  )
  const first = marks[0]
  const last = marks[marks.length - 1]
  if (first === undefined || last === undefined) return null
  return {
    from: editor.view.posAtDOM(first, 0),
    to: editor.view.posAtDOM(last, last.childNodes.length),
  }
}

export const CommentsView = (props: CommentsViewProps) => {
  const queryClient = useQueryClient()
  const doc = useQuery(() => docQuery(props.docId))
  const comments = useQuery(() => commentsQuery(props.docId))
  const members = useQuery(() => membersQuery)
  const session = useQuery(() => sessionQuery)
  const role = () => doc.data?.myRole
  const canComment = () => {
    const current = role()
    return current !== undefined && roleAtLeast(current, "commenter")
  }
  const canManage = () => {
    const current = role()
    return current !== undefined && roleAtLeast(current, "manager")
  }
  const nameOf = (userId: string) =>
    members.data?.find((member) => member.userId === userId)?.displayName ?? t`A former member`
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: commentsQuery(props.docId).queryKey })

  const [showResolved, setShowResolved] = createSignal(false)
  const [replyingTo, setReplyingTo] = createSignal<CommentId | null>(null)
  const threads = createMemo(() =>
    (comments.data ?? []).filter((comment) => comment.parentCommentId === null),
  )
  const repliesOf = (id: CommentId) =>
    (comments.data ?? []).filter((comment) => comment.parentCommentId === id)
  const open = () => threads().filter((comment) => comment.resolvedAt === null)
  const resolved = () => threads().filter((comment) => comment.resolvedAt !== null)
  const pending = () => {
    const current = pendingComment()
    return current?.docId === props.docId ? current : null
  }

  // Comments on text that is no longer in the doc: their highlight is gone from the editor.
  const orphans = createMemo(() => {
    props.revision()
    const editor = props.editor()
    if (editor === undefined) return new Set<string>()
    return new Set(
      open()
        .filter(
          (comment) => anchorOf(comment.anchor) !== null && rangeOf(editor, comment.id) === null,
        )
        .map((comment) => comment.id),
    )
  })

  const create = useMutation(() => ({
    mutationFn: (input: { readonly body: RichDoc; readonly parent: CommentId | null }) => {
      const selection = input.parent === null ? pending() : null
      return callApi((api) =>
        api.docs.createComment({
          params: { docId: props.docId },
          payload: {
            body: input.body,
            anchor:
              selection === null
                ? null
                : { from: selection.from, to: selection.to, quote: selection.quote },
            parentCommentId: input.parent,
          },
        }),
      )
    },
    onSuccess: async (created, input) => {
      // The field of a selection or a reply goes: the focus stays with what was just written.
      const next = input.parent ?? created.id
      if (input.parent === null) setPendingComment(null)
      else setReplyingTo(null)
      await refresh()
      if (next !== null) requestAnimationFrame(() => reveal(next))
    },
  }))
  const update = useMutation(() => ({
    mutationFn: (comment: DocComment) =>
      callApi((api) =>
        api.docs.updateComment({
          params: { commentId: comment.id },
          payload: { resolved: comment.resolvedAt === null, version: comment.version },
        }),
      ),
    onSettled: () => void refresh(),
  }))
  const remove = useMutation(() => ({
    mutationFn: (comment: DocComment) =>
      callApi((api) => api.docs.deleteComment({ params: { commentId: comment.id } })),
    onSettled: () => void refresh(),
  }))

  let resolvedToggle: HTMLButtonElement | undefined
  let list: HTMLDivElement | undefined
  /**
   * A comment leaving the open list (resolved, deleted) takes the focus with it: it goes to the
   * next open comment, else the one before, else "Show resolved comments", else the pane.
   */
  const focusAfter = (comment: DocComment) => {
    const at = open().findIndex((other) => other.id === comment.id)
    if (at === -1) return
    const near = open()[at + 1] ?? open()[at - 1]
    // Once the list is read again: "Show resolved comments" may only now be there.
    void refresh().then(() =>
      requestAnimationFrame(() => {
        const target = (near === undefined ? undefined : elements.get(near.id)) ?? resolvedToggle
        ;(target?.isConnected === true ? target : list)?.focus()
      }),
    )
  }
  const resolve = (comment: DocComment) => {
    const resolving = comment.resolvedAt === null
    update.mutate(comment, {
      onSuccess: (saved) => {
        if (!resolving) return
        focusAfter(comment)
        toast({
          tone: "success",
          title: t`Comment resolved`,
          action: { label: t`Undo`, onClick: () => update.mutate(saved) },
        })
      },
      onError: () => toast({ tone: "error", title: t`The comment could not be changed.` }),
    })
  }

  const elements = new Map<string, HTMLElement>()
  const reveal = (id: string): boolean => {
    const element = elements.get(id)
    if (element === undefined) return false
    element.scrollIntoView({ block: "center" })
    element.focus()
    return true
  }
  // A comment asked for by the address or by a click on its text.
  createEffect(
    on([props.comment, () => comments.isSuccess], ([wanted, loaded]) => {
      if (wanted === undefined || !loaded) return
      if (resolved().some((comment) => comment.id === wanted)) setShowResolved(true)
      requestAnimationFrame(() => {
        if (reveal(wanted)) props.onCommentShown()
      })
    }),
  )
  createEffect(
    on([shownComment, () => comments.isSuccess], ([wanted, loaded]) => {
      if (wanted === null || !loaded) return
      // After the click that asked for it has run its course: the editor takes focus on its own
      // pointer events.
      setTimeout(() => {
        if (reveal(wanted)) setShownComment(null)
      }, 50)
    }),
  )

  const showInText = (comment: DocComment) => {
    const editor = props.editor()
    const range = editor === undefined ? null : rangeOf(editor, comment.id)
    if (editor === undefined || range === null) return
    editor.chain().setTextSelection(range).scrollIntoView().focus().run()
  }

  const Thread = (thread: { readonly comment: DocComment }) => {
    const comment = () => thread.comment
    const anchor = () => anchorOf(comment().anchor)
    const isResolved = () => comment().resolvedAt !== null
    const mine = () => comment().authorId === session.data?.userId
    return (
      <li
        ref={(element) => elements.set(comment().id, element)}
        data-comment-id={comment().id}
        tabIndex={-1}
        aria-label={t`Comment by ${nameOf(comment().authorId)}`}
        class="flex flex-col gap-2 rounded-lg px-3 py-2.5 ring-1 ring-hairline outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <Show when={anchor()}>
          {(range) => (
            <Show
              when={!orphans().has(comment().id) && !isResolved()}
              fallback={
                <p class="flex flex-col gap-0.5 border-s-2 border-hairline ps-2 text-xs text-fg-subtle">
                  <q class="line-clamp-2 break-words">{range().quote}</q>
                  <Show when={orphans().has(comment().id)}>
                    <span>{t`The text this comment was on was removed.`}</span>
                  </Show>
                </p>
              }
            >
              <button
                type="button"
                class="line-clamp-2 border-s-2 border-warning ps-2 text-start text-xs break-words text-fg-subtle hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
                aria-label={t`Show in the text: ${range().quote}`}
                onClick={() => showInText(comment())}
              >
                <q>{range().quote}</q>
              </button>
            </Show>
          )}
        </Show>
        <div class={cx("text-sm", isResolved() && "text-fg-subtle")}>
          <RichTextView doc={comment().body} variant="compact" />
        </div>
        <p class="text-xs text-fg-subtle">
          {nameOf(comment().authorId)}
          {comment().assistedBy === null ? "" : ` ${t`with the assistant`}`} ·{" "}
          <time dateTime={comment().createdAt.toISOString()}>
            {formatDateTime(comment().createdAt)}
          </time>
          {isResolved() ? ` · ${t`Resolved`}` : ""}
        </p>
        <Show when={repliesOf(comment().id).length > 0}>
          <ul aria-label={t`Replies`} class="flex flex-col gap-2 border-s border-hairline ps-3">
            <For each={repliesOf(comment().id)}>
              {(reply) => (
                <li class="flex flex-col gap-0.5">
                  <div class="text-sm">
                    <RichTextView doc={reply.body} variant="compact" />
                  </div>
                  <p class="text-xs text-fg-subtle">
                    {nameOf(reply.authorId)} ·{" "}
                    <time dateTime={reply.createdAt.toISOString()}>
                      {formatDateTime(reply.createdAt)}
                    </time>
                  </p>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={replyingTo() === comment().id}>
          <Composer
            label={t`Reply`}
            placeholder={t`Reply…`}
            autofocus
            onEscape={() => setReplyingTo(null)}
            onSend={(body) => create.mutateAsync({ body, parent: comment().id })}
          />
        </Show>
        <Show when={canComment()}>
          <div class="flex flex-wrap gap-1">
            <Show when={!isResolved() && replyingTo() !== comment().id}>
              <Button size="xs" variant="ghost" onClick={() => setReplyingTo(comment().id)}>
                {t`Reply`}
              </Button>
            </Show>
            <Button
              size="xs"
              variant="ghost"
              disabled={update.isPending}
              onClick={() => resolve(comment())}
            >
              {isResolved() ? t`Reopen` : t`Resolve`}
            </Button>
            <Show when={mine() || canManage()}>
              <Button
                size="xs"
                variant="ghost"
                disabled={remove.isPending}
                onClick={() =>
                  remove.mutate(comment(), {
                    onSuccess: () => focusAfter(comment()),
                    onError: () =>
                      toast({ tone: "error", title: t`The comment could not be deleted.` }),
                  })
                }
              >
                {t`Delete`}
              </Button>
            </Show>
          </div>
        </Show>
      </li>
    )
  }

  return (
    <div
      ref={(element) => (list = element)}
      tabIndex={-1}
      class="flex flex-col gap-3 py-3 outline-none"
    >
      <Show when={canComment()}>
        <Show
          when={pending()}
          fallback={
            <Composer
              label={t`Comment on this doc`}
              placeholder={t`Comment on this doc…`}
              onSend={(body) => create.mutateAsync({ body, parent: null })}
            />
          }
        >
          {(selection) => (
            <section aria-label={t`New comment`} class="flex flex-col gap-2">
              <q class="line-clamp-3 border-s-2 border-warning ps-2 text-xs break-words text-fg-subtle">
                {selection().quote}
              </q>
              <Composer
                label={t`Comment on the selected text`}
                placeholder={t`Add a comment`}
                autofocus
                onReady={handTyping}
                onEscape={() => setPendingComment(null)}
                onSend={(body) => create.mutateAsync({ body, parent: null })}
                actions={
                  <Button size="sm" variant="ghost" onClick={() => setPendingComment(null)}>
                    {t`Cancel`}
                  </Button>
                }
              />
            </section>
          )}
        </Show>
      </Show>
      <Show
        when={comments.isSuccess}
        fallback={
          <p class="px-1 py-2 text-sm text-fg-subtle">
            {comments.isError ? t`The comments could not be loaded.` : t`Loading…`}
          </p>
        }
      >
        <Show
          when={open().length > 0}
          fallback={
            // Not while a comment on a passage is being written: it is that comment's place.
            <Show when={pending() === null}>
              <div class="flex flex-col gap-1 px-1 py-2 text-sm text-fg-subtle">
                <p>{t`No open comments.`}</p>
                <Show when={canComment()}>
                  <p>{t`To comment on a passage, select it and press Ctrl Alt M.`}</p>
                </Show>
              </div>
            </Show>
          }
        >
          <ul aria-label={t`Open comments`} class="flex flex-col gap-2">
            <For each={open()}>{(comment) => <Thread comment={comment} />}</For>
          </ul>
        </Show>
        <Show when={resolved().length > 0}>
          <Button
            ref={(element: HTMLButtonElement) => (resolvedToggle = element)}
            size="xs"
            variant="ghost"
            class="self-start"
            aria-expanded={showResolved()}
            onClick={() => setShowResolved((shown) => !shown)}
          >
            {showResolved()
              ? t`Hide resolved comments`
              : plural(resolved().length, {
                  one: "Show # resolved comment",
                  other: "Show # resolved comments",
                })}
          </Button>
          <Show when={showResolved()}>
            <ul aria-label={t`Resolved comments`} class="flex flex-col gap-2">
              <For each={resolved()}>{(comment) => <Thread comment={comment} />}</For>
            </ul>
          </Show>
        </Show>
      </Show>
    </div>
  )
}
