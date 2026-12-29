import type { DocId } from "@audit/domain/ids"
import { loadDoc } from "@audit/web-core/route-data"
import { createFileRoute } from "@tanstack/solid-router"
import { restoreSplit, validateDocsSearch, type DocsSearch } from "../docs/scope.ts"
import { strictSearch } from "../lib/search.ts"

/** A doc of the space; the workspace (`_app.docs`) draws it. */
export const Route = createFileRoute("/_app/docs/$docId")({
  staticData: { screen: true, opens: ["doc"] },
  validateSearch: strictSearch<DocsSearch>(validateDocsSearch),
  beforeLoad: ({ search, location }) => restoreSplit(search, location, null),
  loader: ({ context, params }) => loadDoc(context.queryClient, params.docId as DocId, null),
  component: () => null,
})
