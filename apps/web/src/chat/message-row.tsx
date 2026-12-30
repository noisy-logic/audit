/**
 * One message: its author and time (once per group), the text through the read-only renderer with
 * link cards, reactions, the thread under it, and on hover or focus its actions. Edited in place
 * with the composer: Enter saves, Escape gives the text back.
 */
import type { Message } from "@audit/domain/chat/schema"
import type { FileRef } from "@audit/domain/files/schema"
import type { MessageId } from "@audit/domain/ids"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { Avatar } from "@audit/kit/avatar"
import { IconButton, type Icon } from "@audit/kit/button"
import { Menu } from "@audit/kit/menu"
import { cx, iconButton, iconSize } from "@audit/kit/recipes.ts"
import { callApi } from "@audit/web-core/api"
import { refusal } from "@audit/web-core/actions/run"
import { formatFullDateTime, formatTime } from "@audit/web-core/time"
import { putMessage } from "@audit/web-core/chat/window"
import {
  joinDocs,
  sameDoc,
  saveText,
  TextConflict,
  type TextBase,
} from "@audit/web-core/text-conflict"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import Bookmark from "lucide-solid/icons/bookmark"
import CornerDownRight from "lucide-solid/icons/corner-down-right"
import Ellipsis from "lucide-solid/icons/ellipsis"
import Pin from "lucide-solid/icons/pin"
import SmilePlus from "lucide-solid/icons/face-slightly-smiling-plus"
import { createComputed, createSignal, For, Show, untrack } from "solid-js"
import { Composer, RichTextView } from "../editor/index.ts"
import { type ConflictChoice, TextConflictDialog } from "../lib/text-conflict-dialog.tsx"

/** The reactions offered first; any other arrives with the message from someone else. */
export const QUICK_REACTIONS = ["👍", "❤️", "😄", "🎉", "👀", "✅", "🙏", "🔥"] as const

export interface MessageRowProps {
  readonly message: Message
  /** Continues the previous message's group: no avatar or name line. */
  readonly compact: boolean
  /** Read only: no actions, no reactions to give (an administrator's look, a deleted root). */
  readonly readOnly?: boolean
  readonly highlighted?: boolean
  readonly editing?: boolean
  /** Opens the thread (the reply count's link and Reply). */
  readonly onReply?: (button: HTMLElement) => void
  readonly onMore?: (button: HTMLElement, fromKeyboard: boolean) => void
  /**
   * Opens the reactions from a menu the list shares; without it, the row has its own. A long
   * conversation draws dozens of rows at a time, and a menu each was most of their cost.
   */
  readonly onReact?: (button: HTMLElement, fromKeyboard: boolean) => void
  readonly onEditEnd?: () => void
  readonly upload?: (file: File) => Promise<FileRef>
  /** In the thread panel: the reply count and Reply are not shown again. */
  readonly inThread?: boolean
}

const react = (message: Message, emoji: string, mine: boolean) =>
  callApi((api) =>
    mine
      ? api.chat.removeReaction({ params: { messageId: message.id }, payload: { emoji } })
      : api.chat.addReaction({ params: { messageId: message.id }, payload: { emoji } }),
  ).then(putMessage, (error: unknown) => toast({ tone: "error", title: refusal(error) }))

/** The reactions to offer on `message`, each removing it when it is already yours. */
export const reactionEntries = (message: Message) =>
  QUICK_REACTIONS.map((emoji) => {
    const mine = message.reactions.some((reaction) => reaction.emoji === emoji && reaction.mine)
    return {
      label: mine ? t`Remove ${emoji}` : emoji,
      onSelect: () => void react(message, emoji, mine),
    }
  })

export const MessageRow = (props: MessageRowProps) => {
  // The actions' tooltips come with the pointer: built for every row drawn, they cost more than
  // the rest of the row. Their buttons and names are there from the start, for the keyboard.
  const [pointed, setPointed] = createSignal(false)
  // The actions are hidden until the row is hovered or holds focus: their icons are drawn then.
  const [shown, setShown] = createSignal(false)
  const time = (style: "short" | "full") =>
    style === "short"
      ? formatTime(props.message.createdAt)
      : formatFullDateTime(props.message.createdAt)
  const deleted = () => props.message.deletedAt !== null
  // What the editing started from: an edit made meanwhile in another window is offered beside it.
  let from: TextBase<RichDoc> | undefined
  createComputed(() => {
    if (!props.editing) from = undefined
    else from ??= untrack(() => ({ value: props.message.body, version: props.message.version }))
  })
  const [conflict, setConflict] = createSignal<{
    readonly theirs: RichDoc
    readonly mine: RichDoc
    readonly choose: (choice: ConflictChoice | null) => void
  }>()
  const send = (doc: RichDoc, base: TextBase<RichDoc>): Promise<Message | undefined> =>
    saveText({
      base,
      mine: doc,
      same: sameDoc,
      send: (body, version) =>
        callApi((api) =>
          api.chat.editMessage({
            params: { messageId: props.message.id as MessageId },
            payload: version === undefined ? { body } : { body, version },
          }),
        ),
      latest: async () => {
        // The message as the server has it: its thread holds it (a root, or a recent reply); else
        // the copy realtime keeps up to date here.
        const root = (props.message.threadRootId ?? props.message.id) as MessageId
        const thread = await callApi((api) =>
          api.chat.thread({ params: { messageId: root }, query: {} }),
        )
        const latest =
          [thread.root, ...thread.replies.messages].find((one) => one.id === props.message.id) ??
          props.message
        return { value: latest.body, version: latest.version }
      },
    })
  const save = async (doc: RichDoc) => {
    let base = from ?? { value: props.message.body, version: props.message.version }
    let mine = doc
    for (;;) {
      try {
        const saved = await send(mine, base)
        if (saved !== undefined) putMessage(saved)
        props.onEditEnd?.()
        return
      } catch (error) {
        if (!(error instanceof TextConflict)) throw error
        const theirs = error.theirs as RichDoc
        const { promise, resolve } = Promise.withResolvers<ConflictChoice | null>()
        setConflict({ theirs, mine, choose: resolve })
        const choice = await promise
        setConflict(undefined)
        // Closed without a choice: the text stays in the box.
        if (choice === null) throw error
        if (choice === "theirs") {
          props.onEditEnd?.()
          return
        }
        base = { value: theirs, version: error.version }
        if (choice === "both") mine = joinDocs(theirs, mine)
      }
    }
  }
  return (
    <article
      aria-label={`${props.message.author.name}, ${time("full")}`}
      data-message-id={props.message.id}
      // Reached with the arrows from a neighbour (see the timeline), not with Tab.
      tabIndex={-1}
      // Not while focus is in it: the buttons are drawn again with their tooltips.
      onPointerEnter={(event) => {
        if (!event.currentTarget.contains(document.activeElement)) setPointed(true)
      }}
      onFocusIn={() => setShown(true)}
      class={cx(
        "group/message relative flex gap-3 px-5 focus-inset hover:bg-tint focus-visible:bg-tint has-focus-visible:bg-tint",
        props.compact ? "py-0.5" : "pt-2 pb-0.5",
        props.highlighted && "bg-warning-tint hover:bg-warning-tint",
      )}
    >
      <div class="relative w-8 shrink-0">
        <Show
          when={!props.compact}
          fallback={
            <>
              <time
                dateTime={new Date(props.message.createdAt).toISOString()}
                class="-ms-3 block pt-0.5 text-end text-xs leading-5 whitespace-nowrap text-fg-subtle opacity-0 group-hover/message:opacity-100 group-focus-visible/message:opacity-100 group-has-focus-visible/message:opacity-100"
              >
                {time("short")}
              </time>
              {/* A message that continues a group has no name line: its marks stand in the
                  gutter, where its time shows on hover. */}
              <span class="absolute inset-x-0 top-0 flex h-6 items-center justify-end gap-0.5 group-hover/message:hidden group-focus-visible/message:hidden group-has-focus-visible/message:hidden">
                <Marks message={props.message} />
              </span>
            </>
          }
        >
          <Avatar name={props.message.author.name} size="base" class="mt-0.5" />
        </Show>
      </div>
      <div class="min-w-0 flex-1">
        <Show when={!props.compact}>
          <p class="flex min-w-0 items-baseline gap-2">
            <span class="truncate text-sm font-semibold text-fg-strong" aria-hidden="true">
              {props.message.author.name}
            </span>
            <Show when={props.message.assistedBy !== null}>
              <span class="shrink-0 text-xs text-fg-subtle">{t`with the assistant`}</span>
            </Show>
            <time
              dateTime={new Date(props.message.createdAt).toISOString()}
              title={time("full")}
              class="shrink-0 text-xs text-fg-subtle"
              aria-hidden="true"
            >
              {time("short")}
            </time>
            <Marks message={props.message} />
          </p>
        </Show>
        <Show
          when={props.editing}
          fallback={
            <Show
              when={!deleted()}
              fallback={<p class="text-sm text-fg-subtle italic">{t`This message was deleted.`}</p>}
            >
              {/* "(edited)" runs on after a closing paragraph, as a word of it; a file is a card
                  about as wide as its name, not the column. */}
              <div
                dir="auto"
                class={cx(
                  "text-sm text-fg [&_[data-block-card]:has(a[download])]:max-w-90",
                  props.message.editedAt !== null &&
                    "[&>div]:inline [&>div>.rich-text]:inline [&_.rich-text>p:last-child]:inline",
                )}
              >
                <RichTextView doc={props.message.body} variant="compact" linkCards />
                <Show when={props.message.editedAt !== null}>
                  <span class="ms-2 text-xs text-fg-subtle">{t`(edited)`}</span>
                </Show>
              </div>
            </Show>
          }
        >
          <div class="my-1 rounded-lg bg-surface ring-1 ring-line">
            <Composer
              label={t`Edit message`}
              initial={props.message.body}
              autofocus
              upload={props.upload}
              onReady={(editor) =>
                // Opened from a menu, which hands focus back to its button as it fades out:
                // the text takes it again after.
                window.setTimeout(() => {
                  if (!editor.isDestroyed && !editor.isFocused) editor.commands.focus("end")
                }, 200)
              }
              onSend={save}
              keys={{
                Escape: () => {
                  props.onEditEnd?.()
                  return true
                },
              }}
            />
            <p class="px-3 pb-1.5 text-xs text-fg-subtle">{t`Enter saves · Escape cancels`}</p>
          </div>
          <TextConflictDialog
            open={conflict() !== undefined}
            theirs={
              <Show when={conflict()}>{(found) => <RichTextView doc={found().theirs} />}</Show>
            }
            mine={<Show when={conflict()}>{(found) => <RichTextView doc={found().mine} />}</Show>}
            onChoose={(choice) => conflict()?.choose(choice)}
            onClose={() => conflict()?.choose(null)}
          />
        </Show>
        <Show when={props.message.reactions.length > 0 && !deleted()}>
          <ul class="mt-1 flex flex-wrap gap-1" aria-label={t`Reactions`}>
            <For each={props.message.reactions}>
              {(reaction) => (
                <li>
                  <button
                    type="button"
                    disabled={props.readOnly}
                    aria-pressed={reaction.mine}
                    aria-label={t`${reaction.emoji} ${reaction.count}`}
                    onClick={() => void react(props.message, reaction.emoji, reaction.mine)}
                    class={cx(
                      "inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs tabular-nums ring-1 pointer-coarse:h-9",
                      reaction.mine
                        ? "bg-info-tint text-fg-strong ring-info"
                        : "bg-surface text-fg ring-line hover:bg-tint",
                    )}
                  >
                    <span aria-hidden="true">{reaction.emoji}</span>
                    <span aria-hidden="true">{reaction.count}</span>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={!props.inThread && props.message.replyCount > 0}>
          <button
            type="button"
            class="mt-1 flex h-7 w-fit items-center gap-1.5 rounded-md px-1.5 -ms-1.5 text-xs font-medium text-link hover:bg-fill pointer-coarse:h-11"
            onClick={(event) => props.onReply?.(event.currentTarget)}
          >
            <CornerDownRight size={14} aria-hidden="true" />
            {props.message.replyCount === 1 ? t`1 reply` : t`${props.message.replyCount} replies`}
            <Show when={props.message.lastReplyAt}>
              {(at) => (
                <span class="font-normal text-fg-subtle">{t`Last reply ${formatTime(at())}`}</span>
              )}
            </Show>
          </button>
        </Show>
      </div>
      <Show when={!props.readOnly && !deleted() && !props.editing}>
        <div
          class={cx(
            "absolute -top-3 end-4 z-10 flex items-center gap-0.5 rounded-lg bg-elevated p-0.5 shadow-lg ring-1 ring-line",
            // A tap shows it over the end of the text being acted on: on touch it stands above.
            "pointer-coarse:top-0 pointer-coarse:-translate-y-full",
            // Kept in the tab order: hidden until the message is hovered or holds focus.
            "opacity-0 group-hover/message:opacity-100 group-focus-visible/message:opacity-100 group-has-focus-visible/message:opacity-100 has-focus-visible:opacity-100",
          )}
        >
          <Show
            when={props.onReact}
            fallback={
              <Menu
                placement="bottom-end"
                entries={reactionEntries(props.message)}
                trigger={(trigger) => (
                  <IconButton {...trigger} icon={SmilePlus} size="sm" label={t`Add reaction`} />
                )}
              />
            }
          >
            {(open) => (
              <RowAction
                icon={SmilePlus}
                label={t`Add reaction`}
                pointed={pointed()}
                shown={shown()}
                menu
                onClick={open()}
              />
            )}
          </Show>
          <Show when={!props.inThread && props.onReply}>
            <RowAction
              icon={CornerDownRight}
              label={t`Reply`}
              pointed={pointed()}
              shown={shown()}
              replyFor={props.message.id}
              onClick={(button) => props.onReply?.(button)}
            />
          </Show>
          <RowAction
            icon={Ellipsis}
            label={t`More actions`}
            pointed={pointed()}
            shown={shown()}
            moreFor={props.message.id}
            onClick={(button, fromKeyboard) => props.onMore?.(button, fromKeyboard)}
          />
        </div>
      </Show>
    </article>
  )
}

/** Pinned for everyone, saved for the person: each a small mark with its name. */
const Marks = (props: { message: Message }) => (
  <>
    <Show when={props.message.pinned}>
      <Pin size={12} class="shrink-0 text-fg-subtle" aria-label={t`Pinned`} role="img" />
    </Show>
    <Show when={props.message.saved}>
      <Bookmark size={12} class="shrink-0 text-fg-subtle" aria-label={t`Saved`} role="img" />
    </Show>
  </>
)

/**
 * One of a row's actions: a plain button until the pointer comes to the row, then the kit's, with
 * its tooltip; its icon is drawn once the actions show (focus in the row). The kit's button
 * spreads its props and builds a tooltip, and an icon spreads its own: for every row drawn they
 * cost more than the rest of the row.
 */
const RowAction = (props: {
  icon: Icon
  label: string
  pointed: boolean
  shown: boolean
  /** Opens a menu. */
  menu?: boolean
  replyFor?: string
  moreFor?: string
  onClick: (button: HTMLElement, fromKeyboard: boolean) => void
}) => (
  <Show
    when={props.pointed}
    fallback={
      <button
        type="button"
        class={iconButton("ghost", "sm")}
        aria-label={props.label}
        aria-haspopup={props.menu ? "menu" : undefined}
        data-reply-for={props.replyFor}
        data-more-for={props.moreFor}
        onClick={(event) => props.onClick(event.currentTarget, event.detail === 0)}
      >
        <Show when={props.shown}>
          <props.icon size={iconSize.sm} aria-hidden="true" />
        </Show>
      </button>
    }
  >
    <IconButton
      icon={props.icon}
      size="sm"
      label={props.label}
      aria-haspopup={props.menu ? "menu" : undefined}
      data-reply-for={props.replyFor}
      data-more-for={props.moreFor}
      onClick={(event) => props.onClick(event.currentTarget, event.detail === 0)}
    />
  </Show>
)
