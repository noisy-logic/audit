import type { DocId } from "@audit/domain/ids"
import { createFileRoute } from "@tanstack/solid-router"
import { Show } from "solid-js"
import { AdminDocPage } from "../admin/admin-doc.tsx"

export const Route = createFileRoute("/_app/admin/docs/$docId")({
  staticData: { screen: true },
  component: () => {
    const params = Route.useParams()
    return (
      <Show when={params().docId} keyed>
        {(docId) => <AdminDocPage docId={docId as DocId} />}
      </Show>
    )
  },
})
