import { createFileRoute } from "@tanstack/solid-router"
import { AdminSecurityPage } from "../admin/security-page.tsx"
import { strictSearch } from "../lib/search.ts"

/** `provider`: the sign-in provider a test sign-in by redirect came back to this page for. */
interface SecuritySearch {
  readonly provider?: string
}

export const Route = createFileRoute("/_app/admin/security")({
  staticData: { screen: true },
  validateSearch: strictSearch<SecuritySearch>((search) =>
    typeof search["provider"] === "string" ? { provider: search["provider"] } : {},
  ),
  component: () => <AdminSecurityPage provider={Route.useSearch()().provider} />,
})
