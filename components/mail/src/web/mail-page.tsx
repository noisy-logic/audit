/**
 * The mail page (`/`), and a conversation by link (`/thread/:threadId`, where notifications and
 * search results lead): it opens on the mail page, in the address the mail page keeps.
 */
import type { PageProps } from "@audit/component-sdk/web"
import { solid, useComponent } from "@audit/component-sdk/web/solid"
import { createEffect } from "solid-js"
import { MailScope } from "./app.tsx"
import { MailScreen } from "./screen.tsx"

const MailPage = (props: PageProps) => {
  const context = useComponent()
  createEffect(() => {
    const threadId = props.params["threadId"]
    if (props.page !== "/thread/:threadId" || threadId === undefined) return
    const query = new URLSearchParams({ thread: threadId })
    const message = props.search.get("message")
    if (message !== null) query.set("message", message)
    context.navigate(`/?${query}`, { replace: true })
  })
  return (
    <MailScope>
      <MailScreen search={props.search} setTitle={props.setTitle} />
    </MailScope>
  )
}

export default solid(MailPage)
