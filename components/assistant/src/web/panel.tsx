/**
 * The assistant's panel: the conversation (picked from a searchable list, or a new one), its turns,
 * what it uses of the open page (each item removable), the composer, and the changes waiting for
 * the person. The answer streams into a log that keeps the reader's place: it follows the end only
 * while the reader is there, and says once, politely, that the answer is complete.
 */
import type { OpenItem, PanelProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { IconButton } from "@audit/kit/button"
import { EmptyState } from "@audit/kit/empty"
import { Combobox } from "@audit/kit/select"
import { Skeleton } from "@audit/kit/skeleton"
import CircleStop from "lucide-solid/icons/circle-stop"
import Plus from "lucide-solid/icons/plus"
import Send from "lucide-solid/icons/send-horizontal"
import Sparkles from "lucide-solid/icons/sparkles"
import Trash from "lucide-solid/icons/trash"
import X from "lucide-solid/icons/x"
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Index,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js"
import { type Availability, type Conversation, keys, type Proposal } from "./api.ts"
import { AnswerView } from "./answer.tsx"
import { createQuery, useAssistant } from "./app.tsx"
import {
  canRetry,
  draft,
  followConversation,
  openConversation,
  removeConversation,
  restoreConversation,
  retry,
  send,
  setDraft,
  state,
  stop,
} from "./store.ts"

const itemKey = (item: OpenItem) => `${item.kind}:${item.id}`

const KINDS = ["project", "task", "doc", "channel", "column", "event", "period"] as const
/** A kind's word; a component's own type by its last part (`calendar:event`: an event). */
const kindWord = (kind: string) => {
  const name = kind.slice(kind.lastIndexOf(":") + 1)
  return `kind_${KINDS.find((known) => known === name) ?? "item"}` as const
}

/** The items a request (an action that opened the panel) asks about, as it sends them. */
const askedItems = (data: object): ReadonlyArray<OpenItem> =>
  "context" in data && Array.isArray(data.context)
    ? data.context.filter(
        (item: unknown): item is OpenItem =>
          typeof item === "object" &&
          item !== null &&
          "kind" in item &&
          typeof item.kind === "string" &&
          "id" in item &&
          typeof item.id === "string" &&
          "title" in item &&
          typeof item.title === "string",
      )
    : []

const Panel = (props: PanelProps) => {
  const { context, t } = useAssistant()
  const availability = createQuery(context, () => ({
    queryKey: keys.availability,
    queryFn: () => context.api.json<Availability>("GET", "/availability"),
  }))
  const conversations = createQuery(context, () => ({
    queryKey: keys.conversations,
    queryFn: () => context.api.json<ReadonlyArray<Conversation>>("GET", "/conversations"),
  }))
  const proposals = createQuery(context, () => ({
    queryKey: keys.proposals,
    queryFn: () => context.api.json<ReadonlyArray<Proposal>>("GET", "/proposals"),
  }))
  onCleanup(context.onRealtime("proposals", () => void proposals().refetch()))
  onCleanup(
    context.onRealtime("conversations", (data) => {
      if (typeof data === "object" && data !== null) void followConversation(context, data)
    }),
  )
  const waiting = () => (proposals().data ?? []).filter((proposal) => proposal.status === "pending")
  const generative = () => availability().data?.generativeUi === true
  const enabled = () => availability().data?.features.assistant !== false

  // What goes with the next question: what an action asked about (an event, the days shown) and
  // the open page, less what the person removed.
  const [removed, setRemoved] = createSignal<ReadonlySet<string>>(new Set())
  const [asked, setAsked] = createSignal<ReadonlyArray<OpenItem>>([])
  const offered = createMemo(() => {
    const open = props.open
    const items = [...asked(), open.project, open.item, ...open.selection].filter(
      (item): item is OpenItem => item !== null,
    )
    return items.filter(
      (item, index) => items.findIndex((other) => itemKey(other) === itemKey(item)) === index,
    )
  })
  const kept = () => offered().filter((item) => !removed().has(itemKey(item)))
  // A new page brings its own context back in full, and only its own.
  createEffect(
    on(
      () => props.open.path,
      () => {
        setRemoved(new Set<string>())
        setAsked([])
      },
      { defer: true },
    ),
  )

  let composer: HTMLTextAreaElement | undefined
  let log: HTMLDivElement | undefined
  // The log follows the end while the reader is at the end; scrolling up leaves it where it is.
  // Only a move up stops it: text arriving below, or turns out of view taking their real height
  // once drawn, never does.
  let following = true
  let lastTop = 0
  let frame = 0
  const atEnd = () => log === undefined || log.scrollHeight - log.scrollTop - log.clientHeight < 48
  const toEnd = () => {
    cancelAnimationFrame(frame)
    // Turns drawn by the scroll take their real height a frame or two later.
    let frames = 3
    const step = () => {
      if (!following || log === undefined) return
      // The reader moved up since the log last followed, and its scroll event has not come yet.
      if (!atEnd() && log.scrollTop < lastTop) {
        following = false
        return
      }
      log.scrollTop = log.scrollHeight
      lastTop = log.scrollTop
      if (--frames > 0) frame = requestAnimationFrame(step)
    }
    step()
  }
  onCleanup(() => cancelAnimationFrame(frame))
  // Another conversation opens at its end.
  createEffect(
    on(
      () => state.conversationId,
      () => {
        following = true
        lastTop = 0
      },
    ),
  )
  createEffect(
    on(() => {
      const last = state.turns.at(-1)
      return [state.turns.length, last?.answer?.text.length, last?.answer?.status]
    }, toEnd),
  )
  // The log and its last turn also change size with no change of state: a proposal's card or a
  // block drawn late, the panel moving between beside the page and a sheet.
  const sized = new ResizeObserver(() => {
    if (following) toEnd()
  })
  onCleanup(() => sized.disconnect())
  createEffect(
    on(
      () => [state.turns.length, state.loading],
      () => {
        if (log === undefined) return
        sized.disconnect()
        sized.observe(log)
        const last = log.querySelector(".ai-turn:last-of-type")
        if (last !== null) sized.observe(last)
      },
    ),
  )
  const streaming = () => state.turns.some((turn) => turn.answer?.status === "streaming")
  const sendOptions = () => ({
    context,
    open: kept(),
    replied: (gist: string) => (gist === "" ? t("replied") : t("repliedWith", { answer: gist })),
  })
  const submit = () => {
    const text = draft().trim()
    if (text === "" || streaming()) return
    setDraft("")
    following = true
    void send({ ...sendOptions(), text })
  }
  const ask = (message: string) => {
    following = true
    void send({ ...sendOptions(), text: message })
  }
  // A request (an action that opened it with a question) is sent as the person's message, with
  // what it asks about in the context.
  createEffect(
    on(
      () => props.request,
      (request) => {
        const data = request?.data
        if (
          typeof data === "object" &&
          data !== null &&
          "ask" in data &&
          typeof data.ask === "string"
        ) {
          setAsked(askedItems(data))
          ask(data.ask)
        } else if (request !== null) composer?.focus()
      },
    ),
  )
  onMount(() => {
    void restoreConversation(context)
    // Opened by the person (focus is on its heading), it is ready for typing.
    if (document.activeElement?.closest("aside, [role=dialog]") !== null) composer?.focus()
  })
  const remove = async (conversation: Conversation) => {
    const sure = await context.confirm({
      title: t("deleteConversationTitle", { title: conversation.title || t("untitled") }),
      description: t("deleteConversationDescription"),
      confirmLabel: t("delete"),
      danger: true,
    })
    if (!sure) return
    await removeConversation(context, conversation.id)
    // The button that asked went with the conversation: the person starts the next one.
    composer?.focus()
  }
  const current = () =>
    (conversations().data ?? []).find((conversation) => conversation.id === state.conversationId)

  return (
    <div class="ai-panel">
      <div class="ai-panel-bar">
        <Combobox
          class="ai-panel-pick"
          label={t("conversation")}
          hideLabel
          placeholder={t("searchConversations")}
          options={(conversations().data ?? []).map((conversation) => ({
            value: conversation.id,
            label: conversation.title || t("untitled"),
            description: new Intl.DateTimeFormat(context.locale, {
              dateStyle: "medium",
              timeZone: context.timeZone,
            }).format(new Date(conversation.updatedAt)),
          }))}
          value={state.conversationId ?? undefined}
          onChange={(id) => {
            if (id !== undefined && id !== state.conversationId) void openConversation(context, id)
          }}
        />
        <IconButton
          variant="ghost"
          icon={Plus}
          label={t("newConversation")}
          onClick={() => {
            void openConversation(context, null)
            composer?.focus()
          }}
        />
        <Show when={current()}>
          {(conversation) => (
            <IconButton
              variant="ghost"
              icon={Trash}
              label={t("deleteConversation")}
              onClick={() => void remove(conversation())}
            />
          )}
        </Show>
      </div>
      <Show when={waiting().length > 0}>
        <a
          class="ai-waiting"
          href={context.href("/proposals")}
          onClick={(event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
            event.preventDefault()
            context.navigate("/proposals")
          }}
        >
          {t("changesWaiting", { count: waiting().length })}
        </a>
      </Show>
      <div
        ref={(element) => (log = element)}
        class="ai-log"
        role="log"
        aria-label={t("conversation")}
        aria-live="off"
        // A log that scrolls takes focus, so it scrolls by keyboard too.
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        onScroll={() => {
          if (log === undefined) return
          if (atEnd()) following = true
          else if (log.scrollTop < lastTop) following = false
          lastTop = log.scrollTop
        }}
      >
        <Show when={!state.loading} fallback={<Skeleton class="h-24 w-full" />}>
          <Show
            when={state.turns.length > 0}
            fallback={
              <EmptyState
                icon={Sparkles}
                size="sm"
                title={enabled() ? t("emptyTitle") : t("conversationsOff")}
                description={enabled() ? t("emptyDescription") : undefined}
              />
            }
          >
            <Index each={state.turns}>
              {(turn, index) => (
                <article class="ai-turn" aria-label={t("turnLabel", { number: index + 1 })}>
                  <div class="ai-question">
                    <p>{turn().question}</p>
                  </div>
                  <Show when={turn().answer}>
                    {(answer) => (
                      <AnswerView
                        answer={answer()}
                        generative={generative()}
                        proposals={proposals().data ?? []}
                        field={props.open.field}
                        ask={ask}
                        retry={
                          canRetry(index)
                            ? () => {
                                void retry(sendOptions())
                                // Retry goes with the failed answer: the person waits in the
                                // composer, not on the page.
                                composer?.focus()
                              }
                            : undefined
                        }
                      />
                    )}
                  </Show>
                </article>
              )}
            </Index>
          </Show>
        </Show>
        <Show when={state.failed}>
          <p class="ai-failure" role="alert">
            {t("conversationFailed")}
          </p>
        </Show>
      </div>
      <form
        class="ai-composer"
        data-composer=""
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <Show when={offered().length > 0}>
          <fieldset class="ai-context" aria-label={t("contextLabel")}>
            {/* Only what is used follows "Uses"; a removed item's button says itself what it does. */}
            <Show when={kept().length > 0}>
              <span class="ai-quiet">{t("uses")}</span>
            </Show>
            <For each={offered()}>
              {(item) => (
                <Show
                  when={!removed().has(itemKey(item))}
                  fallback={
                    <button
                      type="button"
                      class="ai-chip ai-chip-off"
                      onClick={() =>
                        setRemoved(
                          (all) => new Set([...all].filter((key) => key !== itemKey(item))),
                        )
                      }
                    >
                      {t("addBack", { title: item.title })}
                    </button>
                  }
                >
                  <span class="ai-chip">
                    <span class="ai-chip-kind">{t(kindWord(item.kind))}</span>
                    <span class="ai-chip-title">{item.title}</span>
                    <button
                      type="button"
                      class="ai-chip-remove"
                      aria-label={t("removeContext", { title: item.title })}
                      onClick={() => setRemoved((all) => new Set([...all, itemKey(item)]))}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </span>
                </Show>
              )}
            </For>
          </fieldset>
        </Show>
        {/* One box with the send button inside, as the chat's composer; it grows with the text. */}
        <div class="ai-compose-row">
          <textarea
            ref={(element) => (composer = element)}
            class="ai-compose-field"
            aria-label={t("messageAssistant")}
            placeholder={t("askPlaceholder")}
            rows={1}
            disabled={!enabled()}
            value={draft()}
            onInput={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                event.preventDefault()
                submit()
              }
            }}
          />
          <Show
            when={streaming()}
            fallback={
              <IconButton
                type="submit"
                variant="primary"
                icon={Send}
                label={t("send")}
                disabled={draft().trim() === "" || !enabled()}
              />
            }
          >
            <IconButton
              type="button"
              variant="secondary"
              icon={CircleStop}
              label={t("stop")}
              onClick={() => {
                stop()
                // Stop goes away with the answer; the person goes on in the composer.
                composer?.focus()
              }}
            />
          </Show>
        </div>
        <p class="ai-quiet ai-compose-hint">{t("composeHint")}</p>
      </form>
    </div>
  )
}

export default solid(Panel)
