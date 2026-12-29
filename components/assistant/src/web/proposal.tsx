/**
 * A change the assistant proposes, as the person decides on it: what it would change (its fields,
 * and a text's difference line by line, removed and added marked by sign as well as colour), then
 * Approve and Reject while it waits; once decided, how it ended. A refusal on approving (the item
 * changed since, or the person may no longer change it) is said in the card, which stays waiting.
 */
import { commonSubsequence } from "@audit/editor/lcs"
import { Badge } from "@audit/kit/badge"
import { Button } from "@audit/kit/button"
import { createMemo, createSignal, For, Show } from "solid-js"
import { keys, type Proposal, serverMessage } from "./api.ts"
import { useAssistant } from "./app.tsx"
import type { Word } from "./i18n.ts"

const COMMANDS: Readonly<Record<string, Word>> = {
  create_task: "proposalCreateTask",
  update_task: "proposalUpdateTask",
  move_task: "proposalMoveTask",
  assign_task: "proposalAssignTask",
  create_doc: "proposalCreateDoc",
  propose_doc_edit: "proposalEditDoc",
  link_entities: "proposalLink",
  draft_message: "proposalMessage",
  add_comment: "proposalComment",
}

/** The command's own name, without the provider's prefix (`calendar.create_event`). */
const commandName = (command: string) => command.split(/[.:]/).at(-1) ?? command

interface DiffLine {
  readonly kind: "same" | "removed" | "added"
  readonly text: string
}

/** Line by line: what stays, what goes and what comes, in order. */
export const lineDiff = (before: string, after: string): ReadonlyArray<DiffLine> => {
  const a = before.split("\n")
  const b = after.split("\n")
  const pairs = commonSubsequence(a, b)
  const lines: Array<DiffLine> = []
  let i = 0
  let j = 0
  for (const [pi, pj] of [...pairs, [a.length, b.length] as const]) {
    while (i < pi) lines.push({ kind: "removed", text: a[i++] ?? "" })
    while (j < pj) lines.push({ kind: "added", text: b[j++] ?? "" })
    if (i < a.length && j < b.length) lines.push({ kind: "same", text: a[i] ?? "" })
    i++
    j++
  }
  return lines
}

export const ProposalCard = (props: { readonly proposal: Proposal }) => {
  const { context, t } = useAssistant()
  const [busy, setBusy] = createSignal<"accept" | "reject" | null>(null)
  const [refusal, setRefusal] = createSignal<string | null>(null)
  const title = () => {
    const word = COMMANDS[commandName(props.proposal.command)]
    return word === undefined ? props.proposal.preview.summary : t(word)
  }
  const diff = createMemo(() => {
    const found = props.proposal.preview.diff
    return found === undefined ? [] : lineDiff(found.before, found.after)
  })
  const decide = async (how: "accept" | "reject") => {
    setBusy(how)
    setRefusal(null)
    try {
      await context.api.json("POST", `/proposals/${props.proposal.id}/${how}`)
      context.toast({
        title: how === "accept" ? t("proposalApproved") : t("proposalRejected"),
        tone: "success",
      })
    } catch (error) {
      const body = error instanceof Error && "body" in error ? error.body : undefined
      setRefusal(serverMessage(body) ?? t("proposalFailed"))
    } finally {
      setBusy(null)
      await context.queryClient.invalidateQueries({ queryKey: keys.proposals })
    }
  }
  const status = () => props.proposal.status
  return (
    <section class="ai-proposal" aria-label={title()} data-status={status()}>
      <header class="ai-proposal-head">
        <h3 class="ai-proposal-title">{title()}</h3>
        <Show when={status() !== "pending"}>
          <Badge
            tone={
              status() === "approved" ? "success" : status() === "failed" ? "danger" : "neutral"
            }
          >
            {t(
              status() === "approved"
                ? "statusApproved"
                : status() === "rejected"
                  ? "statusRejected"
                  : status() === "expired"
                    ? "statusExpired"
                    : "statusFailed",
            )}
          </Badge>
        </Show>
      </header>
      <p class="ai-proposal-summary">{props.proposal.preview.summary}</p>
      <Show when={props.proposal.preview.fields.length > 0}>
        <dl class="ai-proposal-fields">
          <For each={props.proposal.preview.fields}>
            {(field) => (
              <div>
                <dt>{field.label}</dt>
                <dd>{field.value}</dd>
              </div>
            )}
          </For>
        </dl>
      </Show>
      <Show when={diff().length > 0}>
        <pre class="ai-diff" aria-label={t("changesInText")}>
          <For each={diff()}>
            {(line) => (
              <span class="ai-diff-line" data-kind={line.kind}>
                <span class="ai-diff-sign" aria-hidden="true">
                  {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
                </span>
                <span class="ai-sr">
                  {line.kind === "added" ? t("added") : line.kind === "removed" ? t("removed") : ""}
                </span>
                {line.text === "" ? " " : line.text}
                {"\n"}
              </span>
            )}
          </For>
        </pre>
      </Show>
      <Show when={refusal()}>
        {(message) => (
          <p class="ai-proposal-refusal" role="alert">
            {message()}
          </p>
        )}
      </Show>
      <Show
        when={status() === "pending"}
        fallback={
          <Show when={status() === "failed" && typeof props.proposal.result === "object"}>
            <p class="ai-quiet">{t("proposalFailedHint")}</p>
          </Show>
        }
      >
        <div class="ai-proposal-actions">
          <Button
            variant="primary"
            size="sm"
            loading={busy() === "accept"}
            disabled={busy() !== null}
            onClick={() => void decide("accept")}
          >
            {t("approve")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={busy() === "reject"}
            disabled={busy() !== null}
            onClick={() => void decide("reject")}
          >
            {t("reject")}
          </Button>
          <span class="ai-quiet">
            {t("expiresAt", {
              time: new Intl.DateTimeFormat(context.locale, {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: context.timeZone,
              }).format(new Date(props.proposal.expiresAt)),
            })}
          </span>
        </div>
      </Show>
    </section>
  )
}
