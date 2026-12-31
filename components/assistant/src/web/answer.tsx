/**
 * One answer in the conversation: its Markdown in the app's reader (wikilinks and citations are the
 * app's live links), its generated blocks, the proposals it made, and Copy, Insert and Retry. While
 * it streams, only its last paragraph is drawn again as text arrives: what is above does not move,
 * and a block is drawn once its program is complete. Copy and Insert give the text version, which
 * keeps every link.
 */
import type { TextField } from "@audit/component-sdk/web"
import { RichText } from "@audit/component-sdk/web/solid"
import { MAX_BLOCKS } from "@audit/genui/limits"
import { hasGeneratedBlocks, splitAnswer } from "@audit/genui/segments"
import { Button } from "@audit/kit/button"
import { Skeleton } from "@audit/kit/skeleton"
import Copy from "lucide-solid/icons/copy"
import RotateCcw from "lucide-solid/icons/rotate-ccw"
import TextCursorInput from "lucide-solid/icons/text-cursor-input"
import { createMemo, For, Index, lazy, Match, Show, Suspense, Switch } from "solid-js"
import { copyText, type Failure, type Proposal } from "./api.ts"
import { useAssistant } from "./app.tsx"
import type { Word } from "./i18n.ts"
import { ProposalCard } from "./proposal.tsx"
import type { Answer } from "./store.ts"

const GeneratedBlock = lazy(() => import("./generated.tsx"))

/** The answer as plain Markdown, every block in its text version. */
export const plainAnswer = async (text: string): Promise<string> => {
  if (!hasGeneratedBlocks(text)) return text.trim()
  // The text version needs the block library: loaded only when an answer with blocks is copied.
  const { textVersion } = await import("@audit/genui/text")
  return textVersion(text)
}

/** Paragraphs of Markdown, a fenced code block kept whole, so a finished one is never drawn again. */
export const paragraphs = (markdown: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  let current: Array<string> = []
  let fence: string | null = null
  for (const line of markdown.split("\n")) {
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (opener !== undefined) {
      if (fence === null) fence = opener
      else if (opener[0] === fence[0] && opener.length >= fence.length) fence = null
    }
    if (fence === null && line.trim() === "" && current.length > 0) {
      out.push(current.join("\n"))
      current = []
      continue
    }
    current.push(line)
  }
  if (current.some((line) => line.trim() !== "")) out.push(current.join("\n"))
  return out
}

type Part =
  | { readonly kind: "markdown"; readonly text: string }
  | {
      readonly kind: "block"
      readonly program: string
      readonly closed: boolean
      readonly index: number
    }

/** The read tools whose name has words; another component's tool reads as its name. */
const TOOL_WORDS: Readonly<Partial<Record<string, Word>>> = {
  search_workspace: "tool_search_workspace",
  my_tasks: "tool_my_tasks",
  get_task: "tool_get_task",
  get_item: "tool_get_item",
  whoami: "tool_whoami",
  list_projects: "tool_list_projects",
  list_calendars: "tool_list_calendars",
  list_events: "tool_list_events",
  get_event: "tool_get_event",
}

const FAILURE_WORDS: Readonly<Record<Failure["kind"], Word>> = {
  offline: "failedOffline",
  budget: "failedBudget",
  provider: "failedProvider",
  unavailable: "failedUnavailable",
  unreachable: "failedUnreachable",
  other: "failedOther",
}

export const AnswerView = (props: {
  readonly answer: Answer
  readonly generative: boolean
  readonly proposals: ReadonlyArray<Proposal>
  readonly field: TextField | null
  readonly ask: (message: string) => void
  /** Asks the question again; only the last turn's stopped or failed answer offers it. */
  readonly retry: (() => void) | undefined
}) => {
  const { context, t } = useAssistant()
  const streaming = () => props.answer.status === "streaming"
  const segments = createMemo(() => splitAnswer(props.answer.text, { streaming: streaming() }))
  const parts = createMemo((): ReadonlyArray<Part> => {
    let blocks = 0
    return segments().flatMap((segment): ReadonlyArray<Part> =>
      segment.kind === "markdown"
        ? paragraphs(segment.text).map((text) => ({ kind: "markdown" as const, text }))
        : [{ ...segment, index: blocks++ }],
    )
  })
  const proposals = () =>
    props.answer.proposals.flatMap((id) => props.proposals.filter((proposal) => proposal.id === id))
  const copy = async () => {
    const done = await copyText(await plainAnswer(props.answer.text))
    context.toast({
      title: done ? t("answerCopied") : t("copyFailed"),
      tone: done ? "success" : "error",
    })
  }
  const insert = async () => {
    const field = props.field
    if (field === null) return
    if (!field.insert(await plainAnswer(props.answer.text)))
      context.toast({ title: t("insertFailed"), tone: "error" })
  }
  return (
    <div class="ai-answer" aria-busy={streaming()}>
      <Show when={props.answer.tools.length > 0}>
        <p class="ai-quiet ai-tools">
          {t("usedTools", {
            tools: [
              ...new Set(
                props.answer.tools.map((name) => {
                  // `<component>__<tool>` for a component's tools.
                  const own = name.split("__").at(-1) ?? name
                  const word = TOOL_WORDS[own]
                  return word === undefined ? own.replaceAll("_", " ") : t(word)
                }),
              ),
            ].join(", "),
          })}
        </p>
      </Show>
      <Index each={parts()}>
        {(part) => (
          <Switch>
            <Match when={part().kind === "markdown"}>
              <div class="ai-md">
                <RichText
                  markdown={(() => {
                    const current = part()
                    return current.kind === "markdown" ? current.text : ""
                  })()}
                />
              </div>
            </Match>
            <Match when={part().kind === "block"}>
              {(() => {
                // Read through the part, so new text after the block does not draw it again.
                const block = () => {
                  const current = part()
                  return current.kind === "block"
                    ? current
                    : { program: "", closed: false, index: 0 }
                }
                return (
                  <Show
                    when={block().closed || !streaming()}
                    fallback={
                      <div class="ai-block-pending" aria-hidden="true">
                        <Skeleton class="h-24 w-full" />
                      </div>
                    }
                  >
                    {/* Its own boundary: while the renderer loads, the text around it goes on
                        streaming (a boundary further up would hold its updates until then). */}
                    <Suspense fallback={<Skeleton class="h-24 w-full" />}>
                      <GeneratedBlock
                        program={block().program}
                        asText={!props.generative || block().index >= MAX_BLOCKS}
                        actions={{ ask: props.ask }}
                      />
                    </Suspense>
                  </Show>
                )
              })()}
            </Match>
          </Switch>
        )}
      </Index>
      <Show when={streaming() && props.answer.text === ""}>
        <p class="ai-quiet ai-thinking">{t("thinking")}</p>
      </Show>
      <For each={proposals()}>{(proposal) => <ProposalCard proposal={proposal} />}</For>
      <Show when={props.answer.failure}>
        {(failure) => (
          <div class="ai-failure" role="alert">
            <p>{t(FAILURE_WORDS[failure().kind])}</p>
            <Show when={failure().kind === "provider" || failure().kind === "other"}>
              <p class="ai-quiet">{failure().detail}</p>
            </Show>
          </div>
        )}
      </Show>
      <Show when={props.answer.status === "stopped"}>
        <p class="ai-quiet">{t("stopped")}</p>
      </Show>
      <Show when={!streaming()}>
        <div class="ai-answer-actions">
          <Show when={props.answer.text.trim() !== ""}>
            <Button variant="secondary" size="sm" icon={Copy} onClick={() => void copy()}>
              {t("copyAnswer")}
            </Button>
            <Show when={props.field !== null}>
              <Button
                variant="secondary"
                size="sm"
                icon={TextCursorInput}
                title={t("insertInto", {
                  place: props.field?.item?.title ?? t(`field_${props.field?.in ?? "text"}`),
                })}
                onClick={() => void insert()}
              >
                {t("insert")}
              </Button>
            </Show>
          </Show>
          <Show when={props.retry}>
            {(retry) => (
              <Button variant="secondary" size="sm" icon={RotateCcw} onClick={() => retry()()}>
                {t("retry")}
              </Button>
            )}
          </Show>
        </div>
      </Show>
    </div>
  )
}
