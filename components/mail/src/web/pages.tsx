/**
 * Mail's pages: the mail page (`/`), a conversation by link (`/thread/:threadId`, where
 * notifications and search results lead: it opens on the mail page), a message on its own page
 * (`/compose/:draftId`, on phones and from "Open as a page") and the accounts, and the person's
 * settings panel.
 */
import type { PageProps, SettingsPanelProps } from "@audit/component-sdk/web"
import { solid, useComponent } from "@audit/component-sdk/web/solid"
import { IconButton } from "@audit/kit/button"
import { ArrowLeft } from "lucide-solid"
import { createEffect } from "solid-js"
import { AccountsScreen, SettingsPanel } from "./accounts.tsx"
import { MailScope, useMail } from "./app.tsx"
import { composeFlow } from "./compose-flow.ts"
import { Composer } from "./composer.tsx"
import { MailScreen } from "./screen.tsx"

const MailPage = (props: PageProps) => {
  const context = useComponent()
  // A conversation opened by link shows in the mail page, in the address it keeps.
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

const ComposeScreen = (props: { readonly draftId: string }) => {
  const { context, host, t } = useMail()
  const flow = composeFlow(host, context.queryClient, t, (id) =>
    context.navigate(`/compose/${id}`, { replace: id !== props.draftId }),
  )
  return (
    <div class="mail-compose-page">
      <Composer
        draftId={props.draftId}
        onReplaced={(id) => context.navigate(`/compose/${id}`, { replace: true })}
        onDone={() => context.navigate("/")}
        onQueued={flow.queued}
        chrome={(title, status) => (
          <div class="mail-compose-bar">
            <IconButton
              variant="ghost"
              icon={ArrowLeft}
              label={t("backToMail")}
              onClick={() => context.navigate("/")}
            />
            <h2 class="mail-dock-title" dir="auto">
              {title}
            </h2>
            {status}
          </div>
        )}
      />
    </div>
  )
}

const ComposePage = (props: PageProps) => (
  <MailScope>
    <ComposeScreen draftId={props.params["draftId"] ?? ""} />
  </MailScope>
)

const AccountsPage = () => (
  <MailScope>
    <AccountsScreen />
  </MailScope>
)

const Settings = (props: SettingsPanelProps) => (
  <MailScope>
    <SettingsPanel {...props} />
  </MailScope>
)

export const mail = solid(MailPage)
export const compose = solid(ComposePage)
export const accounts = solid(AccountsPage)
export const settings = solid(Settings)
