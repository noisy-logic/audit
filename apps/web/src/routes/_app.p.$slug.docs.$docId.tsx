import type { DocId } from "@audit/domain/ids"
import { loadDoc } from "@audit/web-core/route-data"
import { createFileRoute } from "@tanstack/solid-router"
import { restoreSplit, validateDocsSearch, type DocsSearch } from "../docs/scope.ts"
import { strictSearch } from "../lib/search.ts"

/** A project's doc; the workspace (`_app.p.$slug.docs`) draws it. */
export const Route = createFileRoute("/_app/p/$slug/docs/$docId")({
  staticData: { screen: true, opens: ["doc"] },
  validateSearch: strictSearch<DocsSearch>(validateDocsSearch),
  beforeLoad: ({ search, location, params }) => restoreSplit(search, location, params.slug),
  loader: ({ context, params }) => loadDoc(context.queryClient, params.docId as DocId, params.slug),
  component: () => null,
})
