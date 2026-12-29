import { createFileRoute } from "@tanstack/solid-router"
import { parseCommentId } from "@audit/web-core/tasks/search"
import { strictSearch } from "../lib/search.ts"
import { TaskByIdPage } from "../tasks/task-by-id-page.tsx"

export const Route = createFileRoute("/_app/t/$taskId")({
  staticData: { screen: true, opens: ["task", "comment"] },
  validateSearch: strictSearch<{ comment?: string }>((search) => {
    const comment = parseCommentId(search["comment"])
    return comment === undefined ? {} : { comment }
  }),
  component: () => {
    const params = Route.useParams()
    const search = Route.useSearch()
    return <TaskByIdPage taskId={params().taskId} comment={search().comment} />
  },
})
