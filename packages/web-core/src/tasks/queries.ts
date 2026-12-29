import type { QueryClient, QueryKey } from "@tanstack/query-core"
import { queryOptions } from "../query.ts"
import type { ProjectId, TaskId } from "@audit/domain/ids"
import { parseTaskRef } from "@audit/domain/projects/refs"
import type { TaskDetail } from "@audit/domain/tasks/schema"
import { callApi } from "../api.ts"
import { keys, LOADED_STALE_TIME, projectAtQuery } from "../queries.ts"

export const taskByNumberQuery = (projectId: ProjectId, number: number) =>
  queryOptions({
    queryKey: ["task", "by-number", projectId, number] as const,
    queryFn: () => callApi((api) => api.tasks.byNumber({ params: { projectId, number } })),
  })

/**
 * A task's page by its project's address and its number: the task, its own entry (`keys.task`)
 * and its subtasks come in one answer, which the page's boot script may have asked for already
 * (`preload.ts`).
 */
export const taskPageQuery = (address: string, number: number) =>
  queryOptions({
    queryKey: ["task", "page", address, number] as const,
    queryFn: async ({ client }) => {
      const page = await callApi((api) => api.tasks.page({ params: { address, number } }))
      client.setQueryData(keys.task(page.task.id), page.task)
      client.setQueryData(subtasksQuery(page.task.id).queryKey, page.subtasks)
      return page.task
    },
  })

/**
 * The task a ref typed into a field names (embedding a task): `engineering#34` anywhere, `#34`
 * inside `within`, the slug of the project the text belongs to; an old slug of a renamed project
 * leads to it too. `null` when the text is no ref, or no project or task the person may see
 * answers to it.
 */
export const findTaskByRef = async (
  queryClient: QueryClient,
  typed: string,
  within: string | null,
): Promise<TaskDetail | null> => {
  const ref = parseTaskRef(typed.trim(), within)
  if (ref === null) return null
  const project = await queryClient.fetchQuery(projectAtQuery(ref.slug)).catch(() => null)
  if (project === null) return null
  return queryClient.fetchQuery(taskByNumberQuery(project.projectId, ref.number)).catch(() => null)
}

export const subtasksQuery = (taskId: TaskId) =>
  queryOptions({
    queryKey: ["task", taskId, "subtasks"] as const,
    queryFn: () => callApi((api) => api.tasks.subtasks({ params: { taskId } })),
    staleTime: LOADED_STALE_TIME,
  })

let featureTaskViews: ReadonlyArray<QueryKey> = []

/** The query families of the features' views of tasks, which task changes make stale. */
export const taskViewKeys = (): ReadonlyArray<QueryKey> => featureTaskViews

/**
 * Adds query families of a feature's views of tasks until the returned function is called.
 * `registerWebFeature` calls it.
 */
export const registerTaskViews = (keys: ReadonlyArray<QueryKey>): (() => void) => {
  featureTaskViews = [...featureTaskViews, ...keys]
  return () => {
    featureTaskViews = featureTaskViews.filter((key) => !keys.includes(key))
  }
}

/** Refreshes the task and the list-like views that show it. Mirrors the realtime invalidation set. */
export const invalidateTask = (queryClient: QueryClient, taskId: TaskId) =>
  Promise.all(
    [["task", taskId], ["tasks"], ["board"], ...featureTaskViews, ["mine"]].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey }),
    ),
  )
