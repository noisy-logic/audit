/**
 * One conversation's messages in the assistant. Loaded when a conversation is shown: answers
 * render rich text, whose editor engine stays out of the app shell.
 */
import { useQuery } from "@tanstack/react-query"
import type { AiConversationId } from "@audit/domain/ids"
import { aiConversationQuery } from "@audit/web-core/ai"
import { ErrorMessage, LoadingRows } from "../feedback.tsx"
import { LiveTurnView, MessageView, type LiveTurn } from "./assistant-parts.tsx"

export default function ConversationMessages({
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
