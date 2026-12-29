/** A message on its own page (`/compose/:draftId`): on phones, and from "Open as a page". */
import type { PageProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { IconButton } from "@audit/kit/button"
import { ArrowLeft } from "lucide-solid"
import { MailScope, useMail } from "./app.tsx"
import { composeFlow } from "./compose-flow.ts"
import { Composer } from "./composer.tsx"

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

export default solid(ComposePage)
