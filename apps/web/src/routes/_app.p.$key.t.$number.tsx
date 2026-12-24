import { useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { SearchX } from "lucide-react"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Button } from "@audit/ui/button.tsx"
import { EmptyState, ErrorMessage, PageBody } from "../components/feedback.tsx"
import { parseCommentId } from "../components/list/task-search.ts"
import { TaskLoadError, TaskPanel, TaskSkeleton } from "../components/task-panel/task-panel.tsx"
import { taskByNumberQuery } from "../components/task-panel/queries.ts"
import { useBoardColumns } from "../components/task-panel/task-sheet.tsx"
import { projectsQuery } from "../lib/queries.ts"

/** `comment`: a comment to scroll to, highlight and focus once the task has loaded. */
interface TaskSearch {
  readonly comment?: string
}

export const Route = createFileRoute("/_app/p/$key/t/$number")({
  staticData: {
    crumb: ({ params }) => ({ label: `${params["key"] ?? ""}-${params["number"] ?? ""}` }),
  },
  validateSearch: (search: Record<string, unknown>): TaskSearch => {
    const comment = parseCommentId(search["comment"])
    return comment === undefined ? {} : { comment }
  },
  component: TaskPage,
})

function TaskPage() {
  const { t } = useLingui()
  const { key, number } = Route.useParams()
  const projects = useQuery(projectsQuery)
  const taskNumber = Number(number)
  const project = projects.data?.find((candidate) => candidate.key === key)

  return (
    <PageBody width="list">
      {!Number.isInteger(taskNumber) || taskNumber <= 0 ? (
        <NotFound title={t`Task not found.`} projectKey={key} />
      ) : projects.isError ? (
        <ErrorMessage error={projects.error} onRetry={() => void projects.refetch()} />
      ) : projects.data === undefined ? (
        <TaskSkeleton />
      ) : project === undefined ? (
        <NotFound title={t`Project not found.`} projectKey={null} />
      ) : (
        <TaskByNumber project={project} number={taskNumber} />
      )}
    </PageBody>
  )
}

function BackToBoard({ projectKey }: { readonly projectKey: string }) {
  const { t } = useLingui()
  return (
    <Button render={<Link to="/p/$key/board" params={{ key: projectKey }} />}>
      {t`Back to the board`}
    </Button>
  )
}

function NotFound({
  title,
  projectKey,
}: {
  readonly title: string
  readonly projectKey: string | null
}) {
  const { t } = useLingui()
  return (
    <EmptyState
      icon={SearchX}
      title={title}
      description={t`It may have been deleted, or you may not have access to it.`}
      action={
        projectKey === null ? (
          <Button render={<Link to="/projects" />}>{t`All projects`}</Button>
        ) : (
          <BackToBoard projectKey={projectKey} />
        )
      }
    />
  )
}

function TaskByNumber({
  project,
  number,
}: {
  readonly project: ProjectSummary
  readonly number: number
}) {
  const { comment } = Route.useSearch()
  const task = useQuery(taskByNumberQuery(project.id, number))
  const columns = useBoardColumns(project)

  if (task.isError) {
    return (
      <TaskLoadError
        error={task.error}
        onRetry={() => void task.refetch()}
        action={<BackToBoard projectKey={project.key} />}
      />
    )
  }
  if (task.data === undefined) return <TaskSkeleton />
  return (
    <TaskPanel
      key={task.data.id}
      projectId={project.id}
      taskId={task.data.id}
      initial={task.data}
      columns={columns}
      commentId={comment}
    />
  )
}
