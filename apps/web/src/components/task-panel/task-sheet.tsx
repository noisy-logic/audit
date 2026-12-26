import { useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Maximize2, X } from "lucide-react"
import type { ReactNode } from "react"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Button } from "@audit/ui/button.tsx"
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@audit/ui/sheet.tsx"
import { boardsQuery } from "@audit/web-core/queries"
import { taskByNumberQuery } from "@audit/web-core/tasks/queries"
import { TaskLoadError, TaskPanel, TaskSkeleton } from "./task-panel.tsx"

/** The default board's columns, for the status field and "Move to". */
export const useBoardColumns = (project: Pick<ProjectSummary, "id" | "defaultBoardId">) => {
  const boards = useQuery(boardsQuery(project.id))
  return boards.data?.find((board) => board.id === project.defaultBoardId)?.columns
}

/**
 * A task opened beside the board or list, in a sheet docked to the end edge. Its number is in the
 * URL (`?task=42`, with `&comment=<id>` for a comment to bring into view), so the panel is a deep
 * link; "Open as page" goes to the task's own page.
 */
export function TaskSheet({
  project,
  number,
  commentId,
  onClose,
}: {
  readonly project: ProjectSummary
  /** The task's number, or `undefined` when no task is open. */
  readonly number: number | undefined
  readonly commentId?: string | undefined
  readonly onClose: () => void
}) {
  const { t } = useLingui()
  return (
    <Sheet open={number !== undefined} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-full gap-0 overflow-y-auto overscroll-contain p-4 sm:max-w-2xl md:p-6"
      >
        {number !== undefined && (
          <SheetTask
            project={project}
            number={number}
            commentId={commentId}
            toolbar={
              <>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t`Open as page`}
                  render={
                    <Link
                      to="/p/$key/t/$number"
                      params={{ key: project.key, number: String(number) }}
                      search={commentId === undefined ? {} : { comment: commentId }}
                    />
                  }
                >
                  <Maximize2 aria-hidden="true" />
                </Button>
                <SheetClose
                  render={<Button variant="ghost" size="icon-sm" aria-label={t`Close`} />}
                >
                  <X aria-hidden="true" />
                </SheetClose>
              </>
            }
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

function SheetTask({
  project,
  number,
  commentId,
  toolbar,
}: {
  readonly project: ProjectSummary
  readonly number: number
  readonly commentId: string | undefined
  readonly toolbar: ReactNode
}) {
  const { t } = useLingui()
  const task = useQuery(taskByNumberQuery(project.id, number))
  const columns = useBoardColumns(project)
  return (
    <>
      <SheetTitle className="sr-only">{task.data?.title ?? t`Task`}</SheetTitle>
      {task.isError ? (
        <div className="space-y-4">
          <div className="flex justify-end">{toolbar}</div>
          <TaskLoadError error={task.error} onRetry={() => void task.refetch()} />
        </div>
      ) : task.data === undefined ? (
        <TaskSkeleton variant="panel" />
      ) : (
        <TaskPanel
          key={task.data.id}
          projectId={project.id}
          taskId={task.data.id}
          initial={task.data}
          columns={columns}
          variant="panel"
          toolbar={toolbar}
          commentId={commentId}
        />
      )}
    </>
  )
}
