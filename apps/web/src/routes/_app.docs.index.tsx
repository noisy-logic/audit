import { loadDocsTree } from "@audit/web-core/route-data"
import { createFileRoute } from "@tanstack/solid-router"
import { validateDocsSearch, type DocsSearch } from "../docs/scope.ts"
import { strictSearch } from "../lib/search.ts"

/** The space's docs with none open; the workspace (`_app.docs`) draws it. */
export const Route = createFileRoute("/_app/docs/")({
  staticData: { screen: true, opens: ["folder"] },
  validateSearch: strictSearch<DocsSearch>(validateDocsSearch),
  loader: ({ context }) => loadDocsTree(context.queryClient, null),
  component: () => null,
})
