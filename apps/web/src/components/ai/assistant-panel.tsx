import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { MessageSquarePlus, Send, Settings, Sparkles, Square, Trash2, X } from "lucide-react"
import type { AiChatStreamMessage, AiStatus } from "@audit/domain/ai/schema"
import type { AiConversationId } from "@audit/domain/ids"
import { Button } from "@audit/ui/button.tsx"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@audit/ui/empty.tsx"
import { Progress } from "@audit/ui/progress.tsx"
import { Select } from "@audit/ui/select.tsx"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@audit/ui/sheet.tsx"
import { Textarea } from "@audit/ui/textarea.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { callApi } from "../../lib/api.ts"
import {
  aiConversationQuery,
  aiConversationsQuery,
  aiKeys,
  aiStatusQuery,
  streamAiChat,
  type AiChatStream,
} from "../../lib/ai.ts"
import { ErrorMessage, LoadingRows } from "../feedback.tsx"
import { LiveTurnView, MessageView, type LiveTurn } from "./assistant-parts.tsx"
import {
  consumePrompt,
  setAssistantOpen,
  useAssistantDocked,
  useAssistantState,
} from "./ai-store.ts"
import { GeneratedActionsContext } from "./generated/actions.ts"

/** The assistant as a sheet over the page, below 1024 px. Mounted once in the app shell. */
export function AssistantPanel() {
  const { open } = useAssistantState()
  const docked = useAssistantDocked()
  if (docked) return null
  return (
    <Sheet open={open} onOpenChange={setAssistantOpen}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
        <AssistantBody docked={false} />
      </SheetContent>
    </Sheet>
  )
}

const WIDTH_KEY = "audit.assistant.width"
const MIN_WIDTH = 320
const MAX_WIDTH = 640
const DEFAULT_WIDTH = 400

const clampWidth = (value: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(value)))

const readWidth = () => {
  try {
    const stored = Number(window.localStorage.getItem(WIDTH_KEY))
    return Number.isFinite(stored) && stored > 0 ? clampWidth(stored) : DEFAULT_WIDTH
  } catch {
    return DEFAULT_WIDTH
  }
}

/** Gives focus back to the top bar's Assistant button when the docked panel closes. */
const closeDocked = () => {
  setAssistantOpen(false)
  document.querySelector<HTMLElement>("[data-assistant-toggle]")?.focus()
}

/**
 * The assistant beside the page from 1024 px: the page stays usable and readable next to it. Its
 * width is resizable (drag or arrow keys on the edge) and remembered, like whether it is open;
 * Escape or the top bar's button closes it. Rendered by the app shell next to `main`.
 */
export function AssistantDock() {
  const { t } = useLingui()
  const { open } = useAssistantState()
  const docked = useAssistantDocked()
  const [width, setWidth] = useState(readWidth)
  const saveWidth = (next: number) => {
    const clamped = clampWidth(next)
    setWidth(clamped)
    try {
      window.localStorage.setItem(WIDTH_KEY, String(clamped))
    } catch {
      // Without storage the width lasts until reload.
    }
  }
  const panel = useRef<HTMLElement>(null)
  // Escape inside the panel closes it, unless a menu, select or tooltip in it handled it first.
  useEffect(() => {
    if (!docked || !open) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      if (!(event.target instanceof Node) || panel.current?.contains(event.target) !== true) return
      event.preventDefault()
      closeDocked()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [docked, open])
  if (!docked || !open) return null
  return (
    <aside
      id="assistant-panel"
      aria-label={t`Assistant`}
      ref={panel}
      style={{ width }}
      className="relative flex min-h-0 shrink-0 flex-col border-s border-hairline bg-surface"
    >
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a focusable splitter is a separator, which an <hr> cannot be
        role="separator"
        aria-orientation="vertical"
        aria-label={t`Resize the assistant`}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        aria-valuenow={width}
        tabIndex={0}
        className="absolute inset-y-0 -start-1 z-10 w-2 cursor-col-resize outline-none hover:bg-focus/30 focus-visible:bg-focus/50"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") saveWidth(width + 16)
          else if (event.key === "ArrowRight") saveWidth(width - 16)
          else return
          event.preventDefault()
        }}
        onPointerDown={(event) => {
          event.preventDefault()
          const startX = event.clientX
          const startWidth = width
          const move = (moved: PointerEvent) => saveWidth(startWidth + startX - moved.clientX)
          const stop = () => {
            window.removeEventListener("pointermove", move)
            window.removeEventListener("pointerup", stop)
          }
          window.addEventListener("pointermove", move)
          window.addEventListener("pointerup", stop)
        }}
      />
      <AssistantBody docked />
    </aside>
  )
}

function ConversationMessages({
  conversationId,
  live,
  generative,
}: {
  readonly conversationId: AiConversationId
  readonly live: LiveTurn | null
  readonly generative: boolean
}) {
  const detail = useQuery(aiConversationQuery(conversationId))
  if (detail.isPending) return <LoadingRows />
  if (detail.isError) return <ErrorMessage error={detail.error} />
  const persisted = new Set(
    detail.data.messages.flatMap((message) =>
      message.parts.flatMap((part) => (part._tag === "proposal" ? [part.proposalId] : [])),
    ),
  )
  return (
    <div className="space-y-5">
      {detail.data.messages.map((message) => (
        <MessageView key={message.id} message={message} generative={generative} />
      ))}
      {live === null ? null : (
        <LiveTurnView live={live} persisted={persisted} generative={generative} />
      )}
    </div>
  )
}

/** Why the assistant cannot answer right now, or null when it can. */
const useNotice = (status: AiStatus | undefined): string | null => {
  const { t } = useLingui()
  if (status === undefined) return null
  if (!status.enabled) return t`AI is turned off for this workspace.`
  if (!status.allowed) return t`Your role cannot use AI in this workspace.`
  if (!status.features.assistant) return t`The assistant is turned off for this workspace.`
  if (!status.hasProvider) return t`No AI provider is configured yet.`
  if (status.monthlyTokenBudget !== null && status.usedTokens >= status.monthlyTokenBudget)
    return t`This month's AI budget is used up.`
  return null
}

/** This month's use against the budget, once more than half of it is used. */
function BudgetMeter({ status }: { readonly status: AiStatus }) {
  const { t, i18n } = useLingui()
  const budget = status.monthlyTokenBudget
  if (budget === null || budget === 0 || status.usedTokens < budget / 2) return null
  const share = Math.min(1, status.usedTokens / budget)
  const used = new Intl.NumberFormat(i18n.locale, { style: "percent" }).format(share)
  return (
    <div className="grid gap-1 border-b border-hairline px-4 py-2 text-xs text-fg-muted">
      <span>{t`${used} of this month's AI budget used`}</span>
      <Progress aria-label={t`AI budget used`} value={Math.round(share * 100)} />
    </div>
  )
}

function AssistantBody({ docked }: { readonly docked: boolean }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const { pageContext, prompt } = useAssistantState()
  const status = useQuery(aiStatusQuery)
  const conversations = useQuery(aiConversationsQuery)
  const [selected, setSelected] = useState<AiConversationId | null>(null)
  const [live, setLive] = useState<LiveTurn | null>(null)
  const [draft, setDraft] = useState("")
  const [turnError, setTurnError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<unknown>(null)
  const [announcement, setAnnouncement] = useState("")
  const stream = useRef<AiChatStream | null>(null)
  // Whether a turn is being sent, streams or settles: read by handlers that may run right after
  // `stopTurn`, before `live` re-renders as null. `turnCount` numbers turns, so one that settles
  // after a newer one started leaves it alone.
  const busy = useRef(false)
  const turnCount = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  // The docked panel takes focus when it opens, so typing goes straight to the composer; with AI
  // unavailable there is no composer, and its heading takes focus, so Escape still closes it.
  useEffect(() => {
    if (docked) (composer.current ?? heading.current)?.focus()
  }, [docked])
  const notice = useNotice(status.data)
  // A notice arriving after the panel opened removes the composer that had focus.
  useEffect(() => {
    if (notice !== null && document.activeElement === document.body) heading.current?.focus()
  }, [notice])
  const generative = status.data?.generativeUi ?? false

  // Closing the panel unmounts this body, which interrupts any turn still streaming.
  useEffect(() => () => stream.current?.stop(), [])

  const [seenPrompt, setSeenPrompt] = useState<typeof prompt>(null)
  if (prompt !== seenPrompt) {
    setSeenPrompt(prompt)
    if (prompt !== null && !prompt.send) setDraft(prompt.text)
  }

  // Follows the answer while it streams, unless the person scrolled up to read.
  useEffect(() => {
    const element = scroller.current
    if (element === null) return
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 120
    if (nearBottom || live === null) element.scrollTop = element.scrollHeight
  }, [live, selected])

  const remove = useMutation({
    mutationFn: (conversationId: AiConversationId) =>
      callApi((api) => api.ai.deleteConversation({ params: { conversationId } })),
    onSuccess: (_result, conversationId) => {
      setSelected((current) => (current === conversationId ? null : current))
      queryClient.removeQueries({ queryKey: aiKeys.conversation(conversationId) })
      void queryClient.invalidateQueries({ queryKey: aiKeys.conversations })
      setAnnouncement(t`Conversation deleted.`)
    },
    onError: (error) => {
      setActionError(error)
    },
  })

  const stopTurn = () => {
    const running = stream.current
    stream.current = null
    busy.current = false
    running?.stop()
    setLive(null)
    if (selected !== null) {
      void queryClient.invalidateQueries({ queryKey: aiKeys.conversation(selected) })
    }
  }

  const choose = (conversationId: AiConversationId | null) => {
    stopTurn()
    setTurnError(null)
    setActionError(null)
    setSelected(conversationId)
  }

  const settleTurn = async (
    conversationId: AiConversationId,
    failed: boolean,
    settling: number,
  ) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: aiKeys.conversation(conversationId) }),
      queryClient.invalidateQueries({ queryKey: aiKeys.conversations }),
      queryClient.invalidateQueries({ queryKey: aiKeys.status }),
    ])
    // A newer turn started meanwhile and is live now.
    if (turnCount.current !== settling) return
    if (failed) setTurnError(t`The assistant stopped before it finished.`)
    busy.current = false
    setLive(null)
    setAnnouncement(failed ? t`The assistant stopped.` : t`The assistant replied.`)
  }

  const applyMessage = (message: AiChatStreamMessage) => {
    switch (message._tag) {
      case "ai.chat.delta":
        setLive((turn) => (turn === null ? null : { ...turn, text: turn.text + message.text }))
        return
      case "ai.chat.tool_call":
        setLive((turn) =>
          turn === null
            ? null
            : {
                ...turn,
                tools: [
                  ...turn.tools,
                  {
                    callId: message.callId,
                    name: message.name,
                    input: message.input,
                    hasOutput: false,
                    output: undefined,
                  },
                ],
              },
        )
        return
      case "ai.chat.tool_result":
        setLive((turn) =>
          turn === null
            ? null
            : {
                ...turn,
                tools: turn.tools.map((tool) =>
                  tool.callId === message.callId
                    ? { ...tool, hasOutput: true, output: message.output }
                    : tool,
                ),
              },
        )
        return
      case "ai.chat.proposal":
        setLive((turn) =>
          turn === null ? null : { ...turn, proposals: [...turn.proposals, message.proposalId] },
        )
        void queryClient.invalidateQueries({ queryKey: aiKeys.proposals })
        return
      case "ai.chat.error":
        setTurnError(message.message)
        return
      case "ai.chat.usage":
      case "ai.chat.done":
        return
    }
  }

  const startTurn = (conversationId: AiConversationId, text: string, started: number) => {
    setLive({ userText: text, text: "", tools: [], proposals: [] })
    stream.current = streamAiChat(
      { conversationId, text },
      {
        onMessage: applyMessage,
        onEnd: (failed) => {
          if (turnCount.current === started) stream.current = null
          void settleTurn(conversationId, failed, started)
        },
      },
    )
  }

  /** Sends `text` in `conversationId`, or in a new conversation when it is null. */
  const sendText = async (text: string, conversationId: AiConversationId | null) => {
    if (text === "" || busy.current || notice !== null) return false
    busy.current = true
    const started = ++turnCount.current
    setTurnError(null)
    setActionError(null)
    try {
      let target = conversationId
      if (target === null) {
        const created = await callApi((api) =>
          api.ai.createConversation({
            payload: {
              title: text.slice(0, 80),
              ...(pageContext === null ? {} : { contextEntityId: pageContext }),
            },
          }),
        )
        target = created.id
        setSelected(created.id)
        void queryClient.invalidateQueries({ queryKey: aiKeys.conversations })
      }
      startTurn(target, text, started)
      return true
    } catch (error) {
      busy.current = false
      setActionError(error)
      return false
    }
  }

  const send = async () => {
    const text = draft.trim()
    if (text === "" || live !== null || notice !== null) return
    setDraft("")
    if (!(await sendText(text, selected))) setDraft(text)
  }

  // A question sent from a generated block outside the panel starts its own conversation.
  useEffect(() => {
    if (prompt === null) return
    consumePrompt()
    if (prompt.send) {
      stopTurn()
      void sendText(prompt.text, null)
    } else composer.current?.focus()
    // Runs once per prompt; the handlers read the latest state when it arrives.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [prompt])

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    void send()
  }

  const conversationOptions = [
    { value: "", label: t`New conversation` },
    ...(conversations.data ?? []).map((conversation) => ({
      value: conversation.id,
      label: conversation.title === "" ? t`Untitled conversation` : conversation.title,
    })),
  ]

  return (
    <GeneratedActionsContext.Provider
      value={{
        ask: (message) => void sendText(message, selected),
        canAsk: live === null && notice === null,
      }}
    >
      <Header docked={docked}>
        <Sparkles aria-hidden="true" className="size-4 text-fg-muted" />
        {docked ? (
          <h2 ref={heading} tabIndex={-1} className="text-base font-semibold">
            <Trans>Assistant</Trans>
          </h2>
        ) : (
          <SheetTitle ref={heading} tabIndex={-1} className="text-base">
            <Trans>Assistant</Trans>
          </SheetTitle>
        )}
        <div className="ms-auto flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t`Assistant settings`}
                  render={
                    <Link
                      to="/settings/assistant"
                      onClick={() => {
                        if (!docked) setAssistantOpen(false)
                      }}
                    />
                  }
                />
              }
            >
              <Settings aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>{t`Assistant settings`}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t`Delete conversation`}
                  disabled={selected === null || live !== null || remove.isPending}
                  onClick={() => {
                    if (selected !== null) remove.mutate(selected)
                  }}
                />
              }
            >
              <Trash2 aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>{t`Delete conversation`}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t`New conversation`}
                  onClick={() => {
                    choose(null)
                    composer.current?.focus()
                  }}
                />
              }
            >
              <MessageSquarePlus aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>{t`New conversation`}</TooltipContent>
          </Tooltip>
        </div>
      </Header>

      <div className="grid gap-1 border-b border-hairline px-4 py-2">
        <Select
          aria-label={t`Conversation`}
          size="sm"
          className="w-full"
          options={conversationOptions}
          value={selected ?? ""}
          onValueChange={(value) => choose(value === "" ? null : (value as AiConversationId))}
        />
        {conversations.isError ? <ErrorMessage error={conversations.error} /> : null}
        {pageContext === null || selected !== null ? null : (
          <p className="text-xs text-fg-muted">
            <Trans>New conversations start with this page as context.</Trans>
          </p>
        )}
      </div>

      {status.isError ? (
        <div className="border-b border-hairline px-4 py-2">
          <ErrorMessage error={status.error} />
        </div>
      ) : null}
      {notice === null || selected === null ? null : (
        <output className="block border-b border-hairline bg-recessed px-4 py-2 text-sm">
          {notice}
        </output>
      )}
      {status.data === undefined ? null : <BudgetMeter status={status.data} />}

      <div
        ref={scroller}
        role="log"
        aria-label={t`Conversation`}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        {status.isPending ? <LoadingRows /> : null}
        {selected === null && live === null && notice !== null ? (
          <Empty className="h-full">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Sparkles aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>
                <Trans>The assistant is unavailable</Trans>
              </EmptyTitle>
              <EmptyDescription>{notice}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}
        {selected === null && live === null && notice === null && !status.isPending ? (
          <Empty className="h-full">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Sparkles aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>
                <Trans>Ask the assistant</Trans>
              </EmptyTitle>
              <EmptyDescription>
                <Trans>
                  Ask about this page, search the workspace, or request drafts. Changes wait for
                  your approval.
                </Trans>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}
        {selected === null ? null : (
          <ConversationMessages conversationId={selected} live={live} generative={generative} />
        )}
        {turnError === null ? null : (
          <p role="alert" className="mt-3 text-sm text-danger">
            {turnError}
          </p>
        )}
        {actionError === null ? null : (
          <div className="mt-3">
            <ErrorMessage error={actionError} />
          </div>
        )}
      </div>

      <output aria-live="polite" className="sr-only">
        {announcement}
      </output>

      {notice === null ? (
        <form
          className="flex items-end gap-2 border-t border-hairline p-3"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          <Textarea
            ref={composer}
            aria-label={t`Message the assistant`}
            placeholder={t`Ask the assistant`}
            value={draft}
            rows={2}
            maxLength={8000}
            className="min-h-10 resize-none"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onComposerKeyDown}
          />
          {live === null ? (
            <Button type="submit" aria-label={t`Send`} disabled={draft.trim() === ""}>
              <Send aria-hidden="true" />
              <span className="max-sm:sr-only">
                <Trans>Send</Trans>
              </span>
            </Button>
          ) : (
            <Button type="button" variant="outline" onClick={stopTurn}>
              <Square aria-hidden="true" />
              <Trans>Stop</Trans>
            </Button>
          )}
        </form>
      ) : null}
    </GeneratedActionsContext.Provider>
  )
}

/** The panel's top row: a sheet header (with the sheet's close button) or a plain row with its own. */
function Header({ docked, children }: { readonly docked: boolean; readonly children: ReactNode }) {
  const { t } = useLingui()
  if (!docked) {
    return (
      <SheetHeader className="flex-row items-center gap-2 border-b border-hairline px-4 py-3 pe-12">
        {children}
      </SheetHeader>
    )
  }
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-hairline px-4">
      {children}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t`Close the assistant`}
        onClick={closeDocked}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}
