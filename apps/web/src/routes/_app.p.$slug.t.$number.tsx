import { createFileRoute } from "@tanstack/solid-router"
import { parseCommentId } from "@audit/web-core/tasks/search"
import { strictSearch } from "../lib/search.ts"
import { TaskPage } from "../tasks/task-page.tsx"

export const Route = createFileRoute("/_app/p/$slug/t/$number")({
  staticData: { screen: true, opens: ["task", "comment"] },
  validateSearch: strictSearch<{ comment?: string }>((search) => {
    const comment = parseCommentId(search["comment"])
    return comment === undefined ? {} : { comment }
  }),
  component: () => {
    const params = Route.useParams()
    const search = Route.useSearch()
    return <TaskPage number={Number(params().number)} comment={search().comment} />
  },
})
