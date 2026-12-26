/** `/` and `/thread/:threadId`: the mail page, the second with a conversation open. */
import type { ComponentPageProps } from "@audit/component-sdk/web"
import { MailApp } from "../mail-app.tsx"

export function MailPage() {
  return <MailApp />
}

/** Notifications and search results link here, naming the message with `?message=`. */
export function ThreadPage({ params, search }: ComponentPageProps) {
  const threadId = params["threadId"] ?? ""
  const messageId = search.get("message")
  return <MailApp key={`${threadId}:${messageId}`} threadId={threadId} messageId={messageId} />
}
