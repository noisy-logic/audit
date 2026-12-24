/**
 * A component's page at `/x/<id>/<path>`: the manifest page the path matches, rendered with its
 * `:name` values and the query string, titled from the manifest, either in the padded column of
 * the app's own pages or across the whole content area (`layout: "full"`).
 */
import { useLingui } from "@lingui/react/macro"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { Button } from "@audit/ui/button.tsx"
import { useQuery } from "@tanstack/react-query"
import { Link, useRouterState } from "@tanstack/react-router"
import { FileQuestion, PowerOff } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { enabledComponentsQuery } from "../../lib/extensions/enabled.ts"
import { localized, matchPage } from "../../lib/extensions/text.ts"
import { EmptyState, LoadingRows, PageBody } from "../feedback.tsx"
import { ComponentFrame } from "./frame.tsx"

/** The padding `main` gives the app's own pages; component pages take the full area by default. */
const PAGE_PADDING = "px-4 pt-4 md:px-8 md:pt-6 md:pb-8"

/** Sets the document title while the page is open. */
const useDocumentTitle = (title: string | null) => {
  useEffect(() => {
    if (title === null) return
    const previous = document.title
    document.title = title
    return () => {
      document.title = previous
    }
  }, [title])
}

function Missing({ name }: { readonly name: string | null }) {
  const { t } = useLingui()
  const home = (
    <Button variant="outline" render={<Link to="/" />}>
      {t`Go home`}
    </Button>
  )
  if (name !== null) {
    return (
      <EmptyState
        icon={PowerOff}
        title={t`${name} was turned off`}
        description={t`The workspace owner turned this component off while you had it open. Its pages come back when it is turned on again.`}
        action={home}
      />
    )
  }
  return (
    <EmptyState
      icon={FileQuestion}
      title={t`Page not found`}
      description={t`No enabled component has this page.`}
      action={home}
    />
  )
}

function ComponentPageBody({
  component,
  rest,
}: {
  readonly component: EnabledComponent
  readonly rest: string
}) {
  const { t, i18n } = useLingui()
  const searchStr = useRouterState({ select: (state) => state.location.searchStr })
  const search = useMemo(() => new URLSearchParams(searchStr), [searchStr])
  const match = matchPage(component.contributes.pages ?? [], rest)
  const title = match === null ? null : localized(match.page.title, i18n.locale)
  useDocumentTitle(title === null ? null : `${title} · ${component.name}`)

  if (match === null) {
    return (
      <div className={PAGE_PADDING}>
        <EmptyState
          icon={FileQuestion}
          title={t`Page not found`}
          description={t`${component.name} has no page at this address.`}
        />
      </div>
    )
  }
  const full = match.page.layout === "full"
  const frame = (
    <ComponentFrame
      component={component}
      className={full ? "flex min-h-0 flex-1 flex-col" : undefined}
      render={(web) => {
        const Page = web.pages?.[match.page.path]
        if (Page === undefined) {
          throw new Error(t`Its web module has no page for ${match.page.path}.`)
        }
        return <Page params={match.params} search={search} />
      }}
    />
  )
  return full ? (
    <div className="flex min-h-0 flex-1 flex-col">{frame}</div>
  ) : (
    <div className={PAGE_PADDING}>
      <PageBody width="list">{frame}</PageBody>
    </div>
  )
}

export function ComponentPage({
  componentId,
  rest,
}: {
  readonly componentId: string
  readonly rest: string
}) {
  const enabled = useQuery(enabledComponentsQuery)
  const component = enabled.data?.find((candidate) => candidate.id === componentId)
  // The name of a component seen enabled during this visit, to say it was turned off.
  const [seen, setSeen] = useState<{ readonly id: string; readonly name: string } | null>(null)
  if (component !== undefined && (seen?.id !== component.id || seen.name !== component.name)) {
    setSeen({ id: component.id, name: component.name })
  }

  if (enabled.isPending) {
    return (
      <div className={PAGE_PADDING}>
        <LoadingRows />
      </div>
    )
  }
  if (component === undefined) {
    return (
      <div className={PAGE_PADDING}>
        <Missing name={seen?.id === componentId ? seen.name : null} />
      </div>
    )
  }
  return <ComponentPageBody key={component.web} component={component} rest={rest} />
}
