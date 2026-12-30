/**
 * One thread beside its conversation, as the task panel sits beside the board: the root, its
 * replies and a composer of its own. On phones it is a page of its own with Back. Escape (or
 * Close) hands focus back to what opened it; a reply typed before is kept as a draft.
 */
import { channelTitle } from "@audit/web-core/chat/channel-title"
import type { ChannelSummary, Message } from "@audit/domain/chat/schema"
import type { ChannelId, MessageId } from "@audit/domain/ids"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { Button, IconButton } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { ResizeHandle } from "@audit/kit/resizable"
import { SkeletonText } from "@audit/kit/skeleton"
import { Tooltip } from "@audit/kit/tooltip"
import { callApi } from "@audit/web-core/api"
import { refusal } from "@audit/web-core/actions/run"
import {
  chatKeys,
  threadOf,
  threadQuery,
  withNewestPage,
  type ThreadPages,
} from "@audit/web-core/chat/queries"
import { dayLabel } from "@audit/web-core/chat/timeline"
import { putMessage } from "@audit/web-core/chat/window"
import { dayOf, today } from "@audit/web-core/time"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useInfiniteQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import BellCheck from "lucide-solid/icons/bell-check"
import BellPlus from "lucide-solid/icons/bell-plus"
import FilePlus from "lucide-solid/icons/file-plus"
import MessageSquareOff from "lucide-solid/icons/message-square-off"
import X from "lucide-solid/icons/x"
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  Suspense,
} from "solid-js"
import { Composer, RichTextGroup } from "../editor/index.ts"
import { claimConnectionNotice } from "../shell/connection-notice.tsx"
import { uploadTo } from "./chat-data.ts"
import { MessageRow } from "./message-row.tsx"
import { DaySeparator } from "./timeline.tsx"

const WIDTH_KEY = "audit.threadPanel.width"
const readWidth = () => {
  const stored = Number(localStorage.getItem(WIDTH_KEY))
  return Number.isFinite(stored) && stored >= 320 && stored <= 560 ? stored : 400
}

export interface ThreadPanelProps {
  readonly channel: ChannelSummary
  readonly rootId: MessageId
  readonly phone: boolean
  readonly canWrite: boolean
  readonly onClose: () => void
  readonly onMore: (message: Message, button: HTMLElement, fromKeyboard: boolean) => void
  readonly editingId?: string
  readonly onEditEnd: (message: Message) => void
}

export const ThreadPanel = (props: ThreadPanelProps) => {
  const queryClient = useQueryClient()
  // The offline notice stays clear of the reply box; on a phone it is the only one in view.
  const [composerBox, setComposerBox] = createSignal<HTMLElement>()
  claimConnectionNotice({ above: composerBox })
  // Toasts come in at the bottom end, where the reply box is: they stand above it instead.
  createEffect(() => {
    const box = composerBox()
    if (box === undefined) return
    const root = document.documentElement
    const place = () =>
      root.style.setProperty(
        "--toast-bottom",
        `${Math.max(0, window.innerHeight - box.getBoundingClientRect().top) + 8}px`,
      )
    const watch = new ResizeObserver(place)
    watch.observe(box)
    window.addEventListener("resize", place)
    onCleanup(() => {
      watch.disconnect()
      window.removeEventListener("resize", place)
      root.style.removeProperty("--toast-bottom")
    })
  })
  const navigate = useNavigate()
  const thread = useInfiniteQuery(() => threadQuery(props.rootId))
  // Not read while pending: that suspends the page around the panel, which took the conversation off
  // the screen for a moment and the focus from the reply field.
  const data = createMemo(() =>
    thread.isPending || thread.data === undefined ? undefined : threadOf(thread.data),
  )
  // The root counts all replies; fewer are loaded until earlier pages come, a sent one may lead.
  const replyCount = createMemo(() =>
    Math.max(data()?.root.replyCount ?? 0, data()?.replies.messages.length ?? 0),
  )
  const channelId = () => props.channel.id as ChannelId
  const [width, setWidth] = createSignal(readWidth())
  let list: HTMLDivElement | undefined
  let lastRead: string | undefined

  // The root in the conversation follows what the thread knows (its reply count, last reply).
  createEffect(() => {
    const root = data()?.root
    if (root !== undefined) putMessage(root)
  })
  // Newest reply in view: read, and the list stays at its end as replies come. Keyed on the
  // newest reply, so earlier replies loaded above leave the view where it is.
  createEffect(
    on(
      () => data()?.replies.messages.at(-1)?.id,
      () => {
        if (list !== undefined) list.scrollTop = list.scrollHeight
        const newest = data()?.replies.messages.at(-1)?.id ?? data()?.root.id
        if (newest === undefined || newest === lastRead || newest === data()?.lastReadId) return
        if (document.visibilityState !== "visible") return
        lastRead = newest
        void callApi((api) =>
          api.chat.threadMarkRead({ params: { messageId: props.rootId } }),
        ).then(
          () => queryClient.invalidateQueries({ queryKey: chatKeys.threads }),
          () => (lastRead = undefined),
        )
      },
    ),
  )

  const reply = async (body: RichDoc) => {
    const sent = await callApi((api) =>
      api.chat.postMessage({
        params: { channelId: channelId() },
        payload: { body, threadRootId: props.rootId },
      }),
    )
    queryClient.setQueryData<ThreadPages>(chatKeys.thread(props.rootId), (pages) =>
      withNewestPage(pages, (view) =>
        view.replies.messages.some((message) => message.id === sent.id)
          ? view
          : {
              ...view,
              following: true,
              replies: { ...view.replies, messages: [...view.replies.messages, sent] },
            },
      ),
    )
    void queryClient.invalidateQueries({ queryKey: chatKeys.thread(props.rootId) })
  }

  /** The page before the oldest reply held, put above it with the reply read kept in place. */
  const loadEarlier = async () => {
    if (thread.isFetchingNextPage) return
    const fromBottom = list === undefined ? 0 : list.scrollHeight - list.scrollTop
    const result = await thread.fetchNextPage()
    if (result.isError) {
      toast({ tone: "error", title: refusal(result.error) })
      return
    }
    // After the rows are drawn: the reply that was read stays where it was, and focus, when the
    // button went with the last page, goes to the replies rather than to the page.
    queueMicrotask(() => {
      if (list === undefined) return
      list.scrollTop = list.scrollHeight - fromBottom
      if (data()?.hasOlder === false) list.focus({ preventScroll: true })
    })
  }

  const follow = async () => {
    const following = data()?.following === true
    try {
      const view = await callApi((api) =>
        following
          ? api.chat.unfollowThread({ params: { messageId: props.rootId } })
          : api.chat.followThread({ params: { messageId: props.rootId } }),
      )
      queryClient.setQueryData<ThreadPages>(chatKeys.thread(props.rootId), (pages) =>
        withNewestPage(pages, () => view),
      )
      void queryClient.invalidateQueries({ queryKey: chatKeys.threads })
    } catch (caught) {
      toast({ tone: "error", title: refusal(caught) })
    }
  }

  const toDoc = async () => {
    try {
      const created = await callApi((api) =>
        api.chat.threadToDoc({
          params: { messageId: props.rootId },
          payload: {
            projectId: props.channel.projectId,
            title: data()?.root.bodyText.slice(0, 120) ?? "",
          },
        }),
      )
      if (created.docId !== undefined) void navigate({ href: `/docs/${created.docId}` })
      else toast({ tone: "success", title: t`Doc created` })
    } catch (caught) {
      toast({ tone: "error", title: refusal(caught) })
    }
  }

  const room = () => props.channel.kind === "public" || props.channel.kind === "private"

  return (
    <aside
      aria-label={t`Thread`}
      class="relative flex min-h-0 w-full shrink-0 flex-col bg-surface md:w-(--thread-width) md:border-s md:border-line"
      style={{ "--thread-width": `${width()}px` }}
    >
      <Show when={!props.phone}>
        <div class="absolute inset-y-0 start-0 z-10 flex">
          <ResizeHandle
            size={width()}
            min={320}
            max={560}
            edge="start"
            label={t`Resize thread`}
            name={t`Resize thread`}
            onResize={(next) => {
              setWidth(next)
              localStorage.setItem(WIDTH_KEY, String(next))
            }}
          />
        </div>
      </Show>
      <div class="flex min-h-14.5 shrink-0 items-center gap-1 border-b border-line ps-4 pe-2">
        <h2 class="min-w-0 flex-1 truncate text-lg font-semibold text-fg-strong">{t`Thread`}</h2>
        <Show when={data()}>
          {(view) => {
            // The text says the state, as the icon does; the name and tooltip say what a press does.
            return (
              <Tooltip
                content={
                  view().following ? t`Stop following this thread` : t`Be told of new replies`
                }
                trigger={(trigger) => (
                  <Button
                    {...trigger}
                    size="sm"
                    variant="ghost"
                    icon={view().following ? BellCheck : BellPlus}
                    aria-label={
                      view().following
                        ? t`Following. Stop following this thread`
                        : t`Follow. Be told of new replies`
                    }
                    onClick={(event) => {
                      if (typeof trigger.onClick === "function") trigger.onClick(event)
                      void follow()
                    }}
                  >
                    {view().following ? t`Following` : t`Follow`}
                  </Button>
                )}
              />
            )
          }}
        </Show>
        <Show when={room() && data() !== undefined && props.canWrite}>
          <IconButton
            icon={FilePlus}
            size="sm"
            label={t`Make a doc of this thread`}
            onClick={() => void toDoc()}
          />
        </Show>
        <Show when={!props.phone}>
          <IconButton
            icon={X}
            size="sm"
            label={t`Close thread`}
            shortcut="Esc"
            onClick={props.onClose}
          />
        </Show>
      </div>
      <div
        ref={(element) => (list = element)}
        tabIndex={-1}
        class="min-h-0 flex-1 overflow-y-auto py-2 outline-none"
      >
        <RichTextGroup>
          <Suspense fallback={<SkeletonText lines={4} class="p-5" />}>
            <Show
              when={!thread.isError}
              fallback={
                <ErrorState
                  size="sm"
                  class="m-4"
                  title={t`This thread can’t be opened`}
                  onRetry={() => void thread.refetch()}
                />
              }
            >
              <Show when={data()} fallback={<SkeletonText lines={4} class="p-5" />}>
                {(view) => (
                  <>
                    <Show
                      when={view().root.deletedAt === null || view().replies.messages.length > 0}
                      fallback={
                        <EmptyState
                          size="sm"
                          class="m-4"
                          icon={MessageSquareOff}
                          title={t`This message was deleted.`}
                        />
                      }
                    >
                      <MessageRow
                        message={view().root}
                        compact={false}
                        inThread
                        readOnly={!props.canWrite}
                        onMore={(button, fromKeyboard) =>
                          props.onMore(view().root, button, fromKeyboard)
                        }
                      />
                    </Show>
                    <div class="flex items-center gap-3 px-5 py-2" role="separator">
                      <span class="text-xs font-medium text-fg-subtle">
                        {replyCount() === 1 ? t`1 reply` : t`${replyCount()} replies`}
                      </span>
                      <span class="h-px flex-1 bg-hairline" />
                    </div>
                    <Show when={view().hasOlder}>
                      <div class="px-5 py-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={thread.isFetchingNextPage}
                          onClick={() => void loadEarlier()}
                        >
                          {t`Show earlier replies`}
                        </Button>
                      </div>
                    </Show>
                    <For each={view().replies.messages}>
                      {(message, index) => {
                        const previous = () => view().replies.messages[index() - 1]
                        // A reply on another day than the one before it (the root for the
                        // first) follows that day's line, as in the conversation.
                        const day = () => {
                          const at = dayOf(message.createdAt)
                          return at === dayOf((previous() ?? view().root).createdAt)
                            ? undefined
                            : dayLabel(at, today(), {
                                today: t`Today`,
                                yesterday: t`Yesterday`,
                              })
                        }
                        const compact = () =>
                          day() === undefined &&
                          previous()?.author.id === message.author.id &&
                          new Date(message.createdAt).getTime() -
                            new Date(previous()?.createdAt ?? 0).getTime() <
                            300_000
                        return (
                          <>
                            <Show when={day()}>{(label) => <DaySeparator label={label()} />}</Show>
                            <MessageRow
                              message={message}
                              compact={compact()}
                              inThread
                              readOnly={!props.canWrite}
                              editing={props.editingId === message.id}
                              upload={uploadTo(channelId())}
                              onMore={(button, fromKeyboard) =>
                                props.onMore(message, button, fromKeyboard)
                              }
                              onEditEnd={() => props.onEditEnd(message)}
                            />
                          </>
                        )
                      }}
                    </For>
                  </>
                )}
              </Show>
            </Show>
          </Suspense>
        </RichTextGroup>
      </div>
      <Show when={props.canWrite}>
        <div
          ref={setComposerBox}
          data-composer
          class="shrink-0 border-t border-line p-3 pb-[max(--spacing(3),var(--safe-bottom))]"
        >
          <div class="rounded-xl bg-surface ring-1 ring-line has-focus-visible:ring-2 has-focus-visible:ring-focus">
            <Composer
              label={t`Reply in thread`}
              placeholder={t`Reply…`}
              draftKey={`thread:${props.rootId}`}
              item={{
                kind: "thread",
                id: props.rootId,
                title: data()?.root.bodyText.slice(0, 120) ?? t`Thread`,
                parent: { kind: "channel", id: channelId(), title: channelTitle(props.channel) },
              }}
              autofocus
              upload={uploadTo(channelId())}
              onSend={reply}
              keys={{
                Escape: () => {
                  props.onClose()
                  return true
                },
              }}
            />
          </div>
        </div>
      </Show>
    </aside>
  )
}
