/**
 * One conversation: its header row, the timeline, who is typing and the composer, with the thread
 * or the details beside it (each a page of its own on phones). Files dropped anywhere on the
 * conversation join the message being written.
 */
import type { ChannelHeader, Message } from "@audit/domain/chat/schema"
import type { ChannelId, MessageId } from "@audit/domain/ids"
import { Banner } from "@audit/kit/banner"
import { Breadcrumbs } from "@audit/kit/page"
import { channelHref } from "@audit/web-core/entity-links"
import MessagesSquare from "lucide-solid/icons/messages-square"
import { Button } from "@audit/kit/button"
import { ErrorState } from "@audit/kit/empty"
import { createMedia, PHONE } from "@audit/kit/media.ts"
import { ContextMenu, type MenuEntry } from "@audit/kit/menu"
import { cx, page } from "@audit/kit/recipes.ts"
import { SkeletonText } from "@audit/kit/skeleton"
import { entityActions } from "@audit/web-core/actions/entity"
import { refusal } from "@audit/web-core/actions/run"
import { announce } from "@audit/web-core/announce"
import { callApi } from "@audit/web-core/api"
import { channelTitle } from "@audit/web-core/chat/channel-title"
import { isRoom, writeLastChannel, type DetailsTab } from "@audit/web-core/chat/model"
import { sendMessage } from "@audit/web-core/chat/outbox"
import { channelQuery, chatKeys, windowsSyncQuery } from "@audit/web-core/chat/queries"
import { setStarred, starredChannels } from "@audit/web-core/chat/starred"
import { typingLabel } from "@audit/web-core/chat/typing"
import { channelWindow } from "@audit/web-core/chat/window"
import { carriesFiles, filesOf } from "@audit/web-core/file-drops"
import { joinPresence, presenceOf, sendTyping } from "@audit/web-core/realtime/connection"
import { subscribeScopes } from "@audit/web-core/realtime/scopes"
import { toast } from "@audit/web-core/toast"
import { plural, t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import type { Editor } from "@tiptap/core"
import Upload from "lucide-solid/icons/upload"
import {
  createEffect,
  createSignal,
  onCleanup,
  onMount,
  Show,
  type JSX,
  type Setter,
} from "solid-js"
import { actionEntries } from "../actions/entity-menu.tsx"
import { Composer, RichTextScopeContext } from "../editor/index.ts"
import { fromStore } from "../lib/reactive.ts"
import { claimConnectionNotice } from "../shell/connection-notice.tsx"
import { usePageTitle } from "../shell/page-title.ts"
import { isMissing, NotFound } from "../shell/route-states.tsx"
import { useTopBar } from "../shell/top-bar.tsx"
import {
  markReadLocally,
  openedToWrite,
  uploadTo,
  useActionContext,
  useChannels,
  useMe,
} from "./chat-data.ts"
import { ConversationHeader, PhoneConversationActions } from "./conversation-header.tsx"
import { TaskFromMessageDialog } from "./chat-dialogs.tsx"
import { DetailsPane } from "./details-pane.tsx"
import { ThreadPanel } from "./thread-panel.tsx"
import { Timeline } from "./timeline.tsx"
import { useOpenItem } from "../lib/open-item.ts"

/** How long after the last key typing counts as paused, for saying new messages. */
const TYPING_PAUSE_MS = 2000

export interface ChannelScreenProps {
  readonly channelId: ChannelId
  readonly threadId: MessageId | undefined
  /** A message a link points at (`?m=`). */
  readonly highlight: MessageId | undefined
  readonly pane: DetailsTab | undefined
  readonly setPane: (pane: DetailsTab | undefined) => void
}

/** What opened the thread or the details: focus goes back there when they close. */
let opener: HTMLElement | undefined

export const ChannelScreen = (props: ChannelScreenProps) => {
  const header = useQuery(() => channelQuery(props.channelId))
  // Only so a connection that could not resume loads the runs again (see `windowsSyncQuery`).
  useQuery(() => windowsSyncQuery)
  const title = () =>
    header.data === undefined ? t`Conversation` : channelTitle(header.data.channel)
  useOpenItem(() =>
    header.data === undefined
      ? null
      : { kind: "channel", id: props.channelId, title: channelTitle(header.data.channel) },
  )
  usePageTitle(title)
  const channels = useChannels()
  const stars = fromStore(starredChannels)
  // The conversation's own buttons on phones, once it is there (see `PhoneConversationActions`).
  const [topActions, setTopActions] = createSignal<() => JSX.Element>()
  useTopBar({
    actions: () => topActions()?.(),
    // "Chat / #channel", with the switcher to the other conversations and the star.
    crumbs: () => (
      <Breadcrumbs
        label={t`Breadcrumb`}
        type={{ label: t`Chat`, href: "/chat", icon: MessagesSquare }}
        object={title()}
        siblings={(channels.data ?? [])
          .filter((channel) => channel.archivedAt === null)
          .map((channel) => ({
            id: channel.id,
            label: channelTitle(channel),
            href: channelHref(channel.id),
          }))}
        switchLabel={t`Switch conversation`}
        starred={stars().includes(props.channelId)}
        onStarredChange={(starred) => setStarred(props.channelId, starred)}
        starLabel={t`Star`}
      />
    ),
    phone: {
      get title() {
        return title()
      },
      back: { label: t`Chat`, href: "/chat" },
    },
  })
  onMount(() => writeLastChannel(props.channelId))
  onCleanup(subscribeScopes([`channel:${props.channelId}`]))

  return (
    <Show
      when={header.data}
      fallback={
        <Show when={header.isError} fallback={<SkeletonText lines={6} class="p-6" />}>
          <Show
            when={isMissing(header.error)}
            fallback={
              <ErrorState
                page
                title={t`This conversation didn’t load`}
                onRetry={() => void header.refetch()}
              />
            }
          >
            <div class={page.frame}>
              <NotFound back={{ href: "/chat", label: t`Go to Chat` }} />
            </div>
          </Show>
        </Show>
      }
    >
      {(data) => <Conversation {...props} header={data()} setTopActions={setTopActions} />}
    </Show>
  )
}

const Conversation = (
  props: ChannelScreenProps & {
    header: ChannelHeader
    setTopActions: Setter<(() => JSX.Element) | undefined>
  },
) => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const context = useActionContext()
  const me = useMe()
  const phone = createMedia(PHONE)
  const window = channelWindow(props.channelId)
  const channel = () => props.header.channel
  const title = () => channelTitle(channel())
  const member = () => channel().isMember
  const archived = () => channel().archivedAt !== null
  const canWrite = () => member() && !archived()
  // The "New" line stays where it was when the conversation opened, while it is read.
  const lastReadAtOpen = channel().lastReadMessageId
  const [editing, setEditing] = createSignal<string>()
  const [taskFrom, setTaskFrom] = createSignal<Message>()
  const [dropping, setDropping] = createSignal(false)
  let composer: Editor | undefined
  let readSent: string | undefined = channel().lastReadMessageId ?? undefined

  void window.open(props.highlight)
  createEffect(() => {
    if (props.highlight !== undefined) void window.open(props.highlight)
  })

  // Others' new messages are said once, in the app's one live region. While the person types
  // they wait, so the reader does not talk over the words being written, and are said together
  // once typing pauses.
  let typedAt = 0
  let waiting: Message[] = []
  let pause: ReturnType<typeof setTimeout> | undefined
  const sayWaiting = () => {
    pause = undefined
    const [only] = waiting
    if (waiting.length === 1 && only !== undefined)
      announce(`${only.author.name}: ${only.bodyText}`)
    else if (waiting.length > 1)
      announce(plural(waiting.length, { one: "# new message", other: "# new messages" }))
    waiting = []
  }
  const onTyped = (event: KeyboardEvent) => {
    if (!(event.target instanceof HTMLElement) || !event.target.isContentEditable) return
    typedAt = Date.now()
    if (pause !== undefined) {
      globalThis.clearTimeout(pause)
      pause = globalThis.setTimeout(sayWaiting, TYPING_PAUSE_MS)
    }
  }
  onCleanup(() => globalThis.clearTimeout(pause))
  onCleanup(
    window.onArrive((messages) => {
      const others = messages.filter((message) => message.author.id !== me()?.userId)
      if (others.length === 0) return
      if (Date.now() - typedAt >= TYPING_PAUSE_MS) {
        for (const message of others) announce(`${message.author.name}: ${message.bodyText}`)
        return
      }
      waiting.push(...others)
      globalThis.clearTimeout(pause)
      pause = globalThis.setTimeout(sayWaiting, TYPING_PAUSE_MS)
    }),
  )

  const scope = `channel:${props.channelId}`
  onCleanup(joinPresence(scope))
  const viewers = fromStore(presenceOf(scope))
  const typing = () =>
    typingLabel(
      viewers()
        .filter((viewer) => viewer.typing && viewer.userId !== me()?.userId)
        .map((viewer) => viewer.name),
    )

  const markRead = (message: Message) => {
    if (!member() || (readSent !== undefined && message.id <= readSent)) return
    readSent = message.id
    markReadLocally(queryClient, props.channelId, message.id)
    void callApi((api) =>
      api.chat.markRead({
        params: { channelId: props.channelId },
        payload: { messageId: message.id },
      }),
    ).catch(() => (readSent = undefined))
  }

  const openThread = (message: Message, from: HTMLElement | undefined) => {
    opener = from
    void navigate({ href: `/c/${props.channelId}/t/${message.id}` })
  }
  const restoreFocus = (fallback: string) =>
    requestAnimationFrame(() => {
      const target = opener?.isConnected ? opener : document.querySelector<HTMLElement>(fallback)
      target?.focus()
      opener = undefined
    })
  const closeThread = () => {
    const root = props.threadId
    void navigate({ href: `/c/${props.channelId}` })
    restoreFocus(`[data-reply-for="${root}"]`)
  }
  const openPane = (tab: DetailsTab, from: HTMLElement) => {
    opener = from
    props.setPane(tab)
  }
  const closePane = () => {
    props.setPane(undefined)
    restoreFocus("[data-details-opener]")
  }

  const endEdit = (message: Message) => {
    // The message being edited (in the conversation or the thread) keeps its place; once its
    // actions are back, focus goes to its More actions, where the edit began.
    const article =
      document.activeElement?.closest<HTMLElement>(`[data-message-id="${message.id}"]`) ??
      document.querySelector<HTMLElement>(`[data-message-id="${message.id}"]`)
    setEditing(undefined)
    requestAnimationFrame(() =>
      article?.querySelector<HTMLElement>(`[data-more-for="${message.id}"]`)?.focus(),
    )
  }
  const editLast = () => {
    const mine = window
      .get()
      .messages.findLast(
        (message) => message.author.id === me()?.userId && message.deletedAt === null,
      )
    if (mine === undefined) return false
    setEditing(mine.id)
    return true
  }

  const messageMenu = (message: Message): ReadonlyArray<MenuEntry> =>
    actionEntries(
      entityActions(
        context,
        {
          kind: "message",
          message,
          channelId: props.channelId,
          canPin: canWrite(),
          onReply:
            message.threadRootId === null && canWrite()
              ? () =>
                  openThread(
                    message,
                    document.querySelector<HTMLElement>(`[data-reply-for="${message.id}"]`) ??
                      undefined,
                  )
              : undefined,
          onCreateTask: canWrite() ? () => setTaskFrom(message) : undefined,
          onEdit: canWrite() ? () => setEditing(message.id) : undefined,
        },
        { me: me() },
      ),
    )

  const join = async () => {
    try {
      await callApi((api) => api.chat.joinChannel({ params: { channelId: props.channelId } }))
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: chatKeys.channel(props.channelId) }),
        queryClient.invalidateQueries({ queryKey: chatKeys.channels }),
        queryClient.invalidateQueries({ queryKey: chatKeys.browse }),
      ])
      announce(t`You joined #${channel().name}`)
      // The banner and its button go: focus goes to the field that now writes in the channel,
      // which draws once the channel says the person is in it.
      const focusComposer = (frames: number) => {
        if (composer !== undefined && !composer.isDestroyed) composer.commands.focus("end")
        else if (frames > 0) requestAnimationFrame(() => focusComposer(frames - 1))
      }
      focusComposer(60)
    } catch (caught) {
      toast({ tone: "error", title: refusal(caught) })
    }
  }

  const attach = async (files: ReadonlyArray<File>) => {
    const editor = composer
    if (editor === undefined) return
    // Loaded with the editor, which is in by now: a static import would pull TipTap into the
    // conversation's own chunk, which reads messages without it.
    const { insertUploadedFile } = await import("@audit/web-core/chat/composer")
    for (const file of files) {
      try {
        const ref = await uploadTo(props.channelId)(file)
        if (!editor.isDestroyed) insertUploadedFile(editor, ref)
      } catch {
        toast({ tone: "error", title: t`The file could not be uploaded.`, description: file.name })
      }
    }
  }

  const channelActions = () =>
    actionEntries(
      entityActions(
        context,
        {
          kind: "channel",
          channel: channel(),
          onSettings: () =>
            openPane(
              "about",
              document.querySelector<HTMLElement>("[data-details-opener]") ?? document.body,
            ),
        },
        { me: me() },
      ),
      // The channel is open already.
      (action) => action.id !== "open",
    )
  // A function is a setter's update: the element's function is handed in one.
  props.setTopActions(() => () => (
    <Show when={phone()}>
      <PhoneConversationActions
        header={props.header}
        pane={props.pane}
        actions={channelActions()}
        onPane={openPane}
      />
    </Show>
  ))
  onCleanup(() => props.setTopActions(undefined))

  const side = () =>
    props.threadId !== undefined ? "thread" : props.pane !== undefined ? "details" : undefined
  const [threadMenu, setThreadMenu] = createSignal<Message>()
  let openThreadMenu: ((anchor: HTMLElement, fromKeyboard: boolean) => void) | undefined
  // Offline, messages wait in the outbox and go by themselves: the notice says so, above the
  // composer it would otherwise cover.
  const [composerBox, setComposerBox] = createSignal<HTMLElement>()
  claimConnectionNotice({
    offline: () =>
      canWrite()
        ? t`You are offline. Messages wait here and are sent when the connection is back.`
        : undefined,
    above: composerBox,
  })

  return (
    <RichTextScopeContext.Provider value={{ docId: null, within: null, canResolve: false }}>
      <div
        class="flex min-h-0 min-w-0 flex-1"
        ref={(element) => element.addEventListener("keydown", onTyped, true)}
      >
        <section
          aria-label={title()}
          class={cx(
            "relative flex min-h-0 min-w-0 flex-1 flex-col",
            phone() && side() !== undefined && "hidden",
          )}
          ref={(element) => {
            // The whole conversation takes files: dragged over it, it shows where they go.
            element.addEventListener("dragover", (event) => {
              if (!canWrite() || !carriesFiles(event.dataTransfer)) return
              event.preventDefault()
              setDropping(true)
            })
            element.addEventListener("dragleave", (event) => {
              if (!element.contains(event.relatedTarget as Node | null)) setDropping(false)
            })
            element.addEventListener("drop", (event) => {
              if (!canWrite() || !carriesFiles(event.dataTransfer)) return
              // The composer's own drop handled it already.
              if (event.defaultPrevented) {
                setDropping(false)
                return
              }
              event.preventDefault()
              setDropping(false)
              void attach(filesOf(event.dataTransfer))
            })
          }}
        >
          <ConversationHeader
            header={props.header}
            title={title()}
            pane={props.pane}
            narrow={side() !== undefined}
            phone={phone()}
            onPane={openPane}
            actions={channelActions()}
          />
          <Show when={archived()}>
            <Banner
              tone="warning"
              class="m-3 mb-0"
            >{t`This channel is archived. It can be read, not written in.`}</Banner>
          </Show>
          <Show when={!member() && channel().kind === "public" && !archived()}>
            <Banner
              tone="info"
              class="m-3 mb-0"
              action={
                <Button size="sm" variant="primary" onClick={() => void join()}>
                  {t`Join channel`}
                </Button>
              }
            >
              {t`You are reading this channel without being in it.`}
            </Banner>
          </Show>
          <Timeline
            window={window}
            title={isRoom(channel()) ? `#${channel().name}` : title()}
            meId={me()?.userId ?? ""}
            meName={me()?.displayName ?? ""}
            lastReadId={lastReadAtOpen}
            highlight={props.highlight}
            readOnly={!canWrite()}
            editingId={editing()}
            menu={messageMenu}
            upload={uploadTo(props.channelId)}
            onReply={canWrite() ? (message, button) => openThread(message, button) : undefined}
            onEditEnd={endEdit}
            onReadNewest={markRead}
            onType={(text) => {
              if (!canWrite() || composer === undefined || composer.isDestroyed) return false
              composer.chain().focus("end").insertContent(text).run()
              return true
            }}
          />
          <Show when={canWrite()}>
            <div
              ref={setComposerBox}
              data-composer
              class="shrink-0 px-4 pb-[max(--spacing(3),var(--safe-bottom))] md:px-5"
            >
              <p class="h-5 truncate text-xs text-fg-subtle">{typing()}</p>
              <div class="rounded-xl bg-surface shadow-xs ring-1 ring-line has-focus-visible:ring-2 has-focus-visible:ring-focus [&_[data-block-card]]:max-w-90">
                <Composer
                  label={t`Message ${title()}`}
                  // A long name would be cut mid-word in the one line a placeholder has.
                  placeholder={title().length > 24 ? t`Write a message` : t`Message ${title()}`}
                  draftKey={`channel:${props.channelId}`}
                  item={{ kind: "channel", id: props.channelId, title: title() }}
                  upload={uploadTo(props.channelId)}
                  onSend={(body) => sendMessage(props.channelId, body)}
                  onTyping={() => sendTyping(scope, true)}
                  onReady={(editor) => {
                    composer = editor
                    if (openedToWrite(props.channelId)) editor.commands.focus("end")
                  }}
                  keys={{ ArrowUp: (editor) => editor.isEmpty && editLast() }}
                />
              </div>
            </div>
          </Show>
          <Show when={dropping()}>
            <div class="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-focus bg-surface/90">
              <Upload size={24} class="text-fg-subtle" aria-hidden="true" />
              <p class="text-base font-medium text-fg-strong">{t`Drop files to attach them to your message`}</p>
            </div>
          </Show>
        </section>
        <Show when={side() === "thread" && props.threadId}>
          {(rootId) => (
            <ContextMenu
              label={t`Message actions`}
              entries={threadMenu() === undefined ? [] : messageMenu(threadMenu() as Message)}
              opener={(open) => (openThreadMenu = open)}
              accepts={() => false}
              class={cx("flex min-h-0", phone() ? "flex-1" : "")}
            >
              <ThreadPanel
                channel={channel()}
                rootId={rootId()}
                phone={phone()}
                canWrite={canWrite()}
                editingId={editing()}
                onEditEnd={endEdit}
                onClose={closeThread}
                onMore={(message, button, fromKeyboard) => {
                  setThreadMenu(message)
                  openThreadMenu?.(button, fromKeyboard)
                }}
              />
            </ContextMenu>
          )}
        </Show>
        <Show when={side() === "details" && props.pane}>
          {(tab) => (
            <DetailsPane
              header={props.header}
              tab={tab()}
              meId={me()?.userId ?? ""}
              onTab={(next) => props.setPane(next)}
              onClose={closePane}
              onJump={(message) => {
                if (phone()) props.setPane(undefined)
                void navigate({ href: `/c/${props.channelId}?m=${message.id}` })
              }}
            />
          )}
        </Show>
      </div>
      <TaskFromMessageDialog
        message={taskFrom()}
        projectId={channel().projectId}
        onClose={() => {
          const from = taskFrom()
          setTaskFrom(undefined)
          // The menu's button is drawn anew as the pointer leaves the row: found by its message.
          if (from !== undefined)
            requestAnimationFrame(() =>
              document.querySelector<HTMLElement>(`[data-more-for="${from.id}"]`)?.focus(),
            )
        }}
      />
    </RichTextScopeContext.Provider>
  )
}
