/** `/compose/:draftId`: a message being written, on its own page (and on narrow screens). */
import { useHost, type ComponentPageProps } from "@audit/component-sdk/web"
import { ArrowLeft } from "lucide-react"
import { useCallback } from "react"
import { useComposeFlow } from "../compose-flow.ts"
import { Composer } from "../composer.tsx"
import { useT } from "../i18n.ts"
import { useMailRealtime } from "../live.ts"
import { PageLink } from "../ui.tsx"

export function ComposePage({ params }: ComponentPageProps) {
  const host = useHost()
  const { t } = useT()
  useMailRealtime()
  const draftId = params["draftId"] ?? ""
  const open = useCallback(
    (id: string) => host.navigate(`/compose/${id}`, { replace: id !== draftId }),
    [draftId, host],
  )
  const flow = useComposeFlow(open)
  return (
    <div className="x:mx-auto x:flex x:min-h-0 x:w-full x:max-w-3xl x:flex-1 x:flex-col x:p-4 x:max-md:p-0">
      <div className="x:flex x:min-h-0 x:flex-1 x:flex-col x:rounded-xl x:bg-surface x:ring-1 x:ring-line x:max-md:rounded-none x:max-md:ring-0">
        <Composer
          key={draftId}
          draftId={draftId}
          focusOnOpen
          onReplaced={(id) => host.navigate(`/compose/${id}`, { replace: true })}
          onDone={() => host.navigate("/")}
          onQueued={flow.queued}
          chrome={(title, status) => (
            <div className="x:flex x:shrink-0 x:items-center x:gap-2 x:border-b x:border-hairline x:p-2">
              <PageLink path="/" variant="ghost" size="icon-sm" label={t("backToMail")}>
                <ArrowLeft aria-hidden="true" />
              </PageLink>
              <h1 className="x:m-0 x:min-w-0 x:flex-1 x:truncate x:text-lg x:font-semibold">
                {title}
              </h1>
              {status}
            </div>
          )}
        />
      </div>
    </div>
  )
}
