import { Fragment } from "react"
import { Option, Schema } from "effect"
import { Trans, useLingui } from "@lingui/react/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { AiMessage, AiPart } from "@audit/domain/ai/schema"
import type { AiProposalId } from "@audit/domain/ids"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Spinner } from "@audit/ui/spinner.tsx"
import { Copy as CopyIcon } from "lucide-react"
import { toast } from "sonner"
import { callApi } from "@audit/web-core/api"
import { aiKeys, aiProposalsQuery } from "@audit/web-core/ai"
import { ErrorMessage, LoadingRows } from "../feedback.tsx"
import { AnswerText, answerAsText } from "./generated/answer.tsx"

export interface LiveTool {
  readonly callId: string
  readonly name: string
  readonly input: unknown
  readonly hasOutput: boolean
  readonly output: unknown
}

/** The turn currently streaming, before the conversation is refetched. */
export interface LiveTurn {
  readonly userText: string
  readonly text: string
  readonly tools: ReadonlyArray<LiveTool>
  readonly proposals: ReadonlyArray<AiProposalId>
}

/** Only http(s) and same-origin paths become links; anything else renders as plain text. */
const safeHref = (url: string): string | null => (/^(https?:\/\/|\/(?!\/))/.test(url) ? url : null)

interface Citation {
  readonly key: string
  readonly title: string
  readonly href: string | null
}

const CitationOutput = Schema.Struct({
  citations: Schema.Array(
    Schema.Struct({
      entityId: Schema.optional(Schema.String),
      title: Schema.optional(Schema.String),
      url: Schema.String,
    }),
  ),
})

/** Citations come from retrieval tool outputs shaped `{ citations: [{ entityId, title, url }] }`. */
const citationsOf = (output: unknown): ReadonlyArray<Citation> => {
  const parsed = Schema.decodeUnknownOption(CitationOutput)(output)
  if (Option.isNone(parsed)) return []
  return parsed.value.citations.map((item) => {
    const title = item.title === undefined || item.title === "" ? item.url : item.title
    return { key: item.entityId ?? item.url, title, href: safeHref(item.url) }
  })
}

export function CitationChips({ output }: { readonly output: unknown }) {
  const { t } = useLingui()
  const citations = citationsOf(output)
  if (citations.length === 0) return null
  return (
    <ul aria-label={t`Sources`} className="flex flex-wrap gap-1.5">
      {citations.map((citation) => (
        <li key={citation.key}>
          {citation.href === null ? (
            <span className="inline-flex rounded-full border px-2 py-0.5 text-xs">
              {citation.title}
            </span>
          ) : (
            <a
              href={citation.href}
              className="inline-flex rounded-full border px-2 py-0.5 text-xs text-link underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
            >
              {citation.title}
            </a>
          )}
        </li>
      ))}
    </ul>
  )
}

export function ToolCard({
  kind,
  name,
  value,
}: {
  readonly kind: "call" | "result"
  readonly name: string
  readonly value: unknown
}) {
  const { t } = useLingui()
  return (
    <details className="rounded-md border bg-recessed/40 px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        {kind === "call" ? t`Tool: ${name}` : t`Tool result: ${name}`}
      </summary>
      <pre className="mt-2 max-h-48 overflow-auto text-xs break-all whitespace-pre-wrap">
        {JSON.stringify(value, null, 2)}
      </pre>
    </details>
  )
}

interface Preview {
  readonly summary: string
  readonly fields: ReadonlyArray<{ readonly label: string; readonly value: string }>
  readonly diff: { readonly before: string; readonly after: string } | null
}

const PreviewShape = Schema.Struct({
  summary: Schema.String,
  fields: Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
  diff: Schema.optional(Schema.Struct({ before: Schema.String, after: Schema.String })),
})

/** Reads the backend proposal preview `{ summary, fields, diff? }`; null when the shape differs. */
const readPreview = (preview: unknown): Preview | null => {
  const parsed = Schema.decodeUnknownOption(PreviewShape)(preview)
  if (Option.isNone(parsed)) return null
  return {
    summary: parsed.value.summary,
    fields: parsed.value.fields,
    diff: parsed.value.diff ?? null,
  }
}

function DiffBlock({ label, text }: { readonly label: string; readonly text: string }) {
  return (
    <div>
      <p className="mb-1 text-xs text-fg-muted">{label}</p>
      <pre className="max-h-40 overflow-auto rounded bg-recessed p-2 text-xs break-words whitespace-pre-wrap">
        {text}
      </pre>
    </div>
  )
}

export function ProposalCard({ proposalId }: { readonly proposalId: AiProposalId }) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const proposals = useQuery(aiProposalsQuery)
  const decide = useMutation({
    mutationFn: (decision: "approve" | "reject") =>
      decision === "approve"
        ? callApi((api) => api.ai.approveProposal({ params: { proposalId } }))
        : callApi((api) => api.ai.rejectProposal({ params: { proposalId } })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: aiKeys.proposals }),
  })

  if (proposals.isPending) return <LoadingRows />
  if (proposals.isError) return <ErrorMessage error={proposals.error} />
  const proposal = proposals.data.find((item) => item.id === proposalId)
  if (proposal === undefined) return null

  // Keyed by the command a proposal runs on approval.
  const commandLabels: Record<string, string | undefined> = {
    "task.create": t`Create task`,
    "task.update": t`Update task`,
    "task.move": t`Move task`,
    "task.link": t`Link items`,
    "doc.create": t`Create document`,
    "doc.edit.apply": t`Edit document`,
    "event.create": t`Create event`,
    "message.post": t`Draft message`,
  }
  const statusLabels: Record<typeof proposal.status, string> = {
    pending: t`Waiting for approval`,
    approved: t`Approved`,
    rejected: t`Rejected`,
    expired: t`Expired`,
    failed: t`Failed`,
  }
  const command = commandLabels[proposal.command] ?? proposal.command
  const preview = readPreview(proposal.preview)

  return (
    <section aria-label={command} className="space-y-2 rounded-md border bg-surface p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{command}</h3>
        <Badge variant="secondary">{statusLabels[proposal.status]}</Badge>
      </div>
      {preview === null ? (
        <pre className="max-h-40 overflow-auto text-xs break-all whitespace-pre-wrap">
          {JSON.stringify(proposal.preview, null, 2)}
        </pre>
      ) : (
        <>
          {preview.summary === "" ? null : <p>{preview.summary}</p>}
          {preview.fields.length === 0 ? null : (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              {preview.fields.map((field, index) => (
                <Fragment key={index}>
                  <dt className="text-fg-muted">{field.label}</dt>
                  <dd className="break-words">{field.value}</dd>
                </Fragment>
              ))}
            </dl>
          )}
          {preview.diff === null ? null : (
            <div className="grid gap-2 md:grid-cols-2">
              <DiffBlock label={t`Before`} text={preview.diff.before} />
              <DiffBlock label={t`After`} text={preview.diff.after} />
            </div>
          )}
        </>
      )}
      {proposal.status === "pending" ? (
        <div className="flex gap-2">
          <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate("approve")}>
            <Trans>Approve</Trans>
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={decide.isPending}
            onClick={() => decide.mutate("reject")}
          >
            <Trans>Reject</Trans>
          </Button>
        </div>
      ) : null}
      {decide.isError ? <ErrorMessage error={decide.error} /> : null}
    </section>
  )
}

/**
 * One stored part. `markdown`: a text part is an assistant answer, written in the Markdown dialect,
 * with generated blocks that render when `generative` is on and read as text otherwise.
 */
export function PartView({
  part,
  markdown,
  generative = false,
}: {
  readonly part: AiPart
  readonly markdown: boolean
  readonly generative?: boolean
}) {
  switch (part._tag) {
    case "text":
      return markdown ? (
        <AnswerText text={part.text} generative={generative} className="text-sm" />
      ) : (
        <p className="text-sm break-words whitespace-pre-wrap">{part.text}</p>
      )
    case "tool-call":
      return <ToolCard kind="call" name={part.name} value={part.input} />
    case "tool-result":
      return (
        <>
          <ToolCard kind="result" name={part.name} value={part.output} />
          <CitationChips output={part.output} />
        </>
      )
    case "proposal":
      return <ProposalCard proposalId={part.proposalId} />
  }
}

/** Copies an answer as its text version: plain Markdown that pastes into a doc with its links. */
export function CopyAnswerButton({ text }: { readonly text: string }) {
  const { t } = useLingui()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(await answerAsText(text))
      toast.success(t`Copied.`)
    } catch {
      toast.error(t`Copy failed. Select the text and copy it manually.`)
    }
  }
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={t`Copy answer`}
      className="text-fg-muted opacity-70 group-hover/message:opacity-100 focus-visible:opacity-100"
      onClick={() => void copy()}
    >
      <CopyIcon aria-hidden="true" />
    </Button>
  )
}

export function MessageView({
  message,
  generative,
}: {
  readonly message: AiMessage
  readonly generative: boolean
}) {
  const { t } = useLingui()
  const mine = message.role === "user"
  const text = message.parts
    .flatMap((part) => (part._tag === "text" ? [part.text] : []))
    .join("\n\n")
  if (mine) {
    return (
      <div className="ms-auto max-w-[85%] space-y-2 rounded-xl rounded-ee-sm bg-accent px-3 py-2 text-accent-fg">
        <p className="sr-only">{t`You:`}</p>
        {message.parts.map((part, index) => (
          <PartView key={index} part={part} markdown={false} />
        ))}
      </div>
    )
  }
  return (
    <div className="group/message max-w-full space-y-2">
      {message.parts.map((part, index) => (
        <PartView key={index} part={part} markdown generative={generative} />
      ))}
      {text.trim() === "" ? null : (
        <div className="flex justify-end">
          <CopyAnswerButton text={text} />
        </div>
      )}
    </div>
  )
}

/** `persisted`: proposals already shown by stored messages, so the live turn doesn't repeat them. */
export function LiveTurnView({
  live,
  persisted,
  generative,
}: {
  readonly live: LiveTurn
  readonly persisted: ReadonlySet<string>
  readonly generative: boolean
}) {
  return (
    <div className="space-y-4">
      <div className="ms-auto max-w-[85%] rounded-xl rounded-ee-sm bg-accent px-3 py-2 text-accent-fg">
        <p className="text-sm break-words whitespace-pre-wrap">{live.userText}</p>
      </div>
      <div className="space-y-2" aria-busy="true">
        {live.text === "" ? null : (
          <AnswerText text={live.text} generative={generative} streaming className="text-sm" />
        )}
        {live.tools.map((tool) => (
          <Fragment key={tool.callId}>
            <ToolCard kind="call" name={tool.name} value={tool.input} />
            {tool.hasOutput ? (
              <>
                <ToolCard kind="result" name={tool.name} value={tool.output} />
                <CitationChips output={tool.output} />
              </>
            ) : null}
          </Fragment>
        ))}
        {live.proposals
          .filter((proposalId) => !persisted.has(proposalId))
          .map((proposalId) => (
            <ProposalCard key={proposalId} proposalId={proposalId} />
          ))}
        {live.text === "" && live.tools.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-fg-muted">
            <Spinner className="size-3.5" />
            <Trans>Thinking…</Trans>
          </p>
        ) : null}
      </div>
    </div>
  )
}
