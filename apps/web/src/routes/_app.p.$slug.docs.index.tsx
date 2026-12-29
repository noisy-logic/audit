import { loadProjectDocsTree } from "@audit/web-core/route-data"
import { createFileRoute } from "@tanstack/solid-router"
import { validateDocsSearch, type DocsSearch } from "../docs/scope.ts"
import { strictSearch } from "../lib/search.ts"

/** A project's docs with none open; the workspace (`_app.p.$slug.docs`) draws it. */
export const Route = createFileRoute("/_app/p/$slug/docs/")({
  staticData: { screen: true, opens: ["folder"] },
  validateSearch: strictSearch<DocsSearch>(validateDocsSearch),
  loader: ({ context, params }) => loadProjectDocsTree(context.queryClient, params.slug),
  component: () => null,
})
