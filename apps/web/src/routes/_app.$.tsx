import { createFileRoute, Link } from "@tanstack/react-router"
import { Trans, useLingui } from "@lingui/react/macro"
import { FileQuestion, Search } from "lucide-react"
import { Button } from "@audit/ui/button.tsx"
import { EmptyState, PageBody } from "../components/feedback.tsx"

/** The search page with nothing filled in. */
const NO_SEARCH = {
  q: undefined,
  types: undefined,
  projectId: undefined,
  authorId: undefined,
  from: undefined,
  to: undefined,
  mentionsMe: undefined,
  cursor: undefined,
}

/** Unknown URL under `_app`: renders inside the shell; the `_app` guard handles signed-out users. */
export const Route = createFileRoute("/_app/$")({
  component: NotFoundPage,
})

function NotFoundPage() {
  const { t } = useLingui()
  return (
    <PageBody width="form" className="pt-8 md:pt-16">
      <EmptyState
        icon={FileQuestion}
        title={t`Page not found`}
        description={t`The page you were looking for does not exist or was moved.`}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button render={<Link to="/" />}>
              <Trans>Go home</Trans>
            </Button>
            <Button variant="outline" render={<Link to="/search" search={NO_SEARCH} />}>
              <Search aria-hidden="true" />
              <Trans>Search</Trans>
            </Button>
          </div>
        }
      />
    </PageBody>
  )
}
