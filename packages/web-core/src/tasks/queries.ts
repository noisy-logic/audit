import type { QueryClient, QueryKey } from "@tanstack/query-core"
import { queryOptions } from "../query.ts"
import type { ProjectId, TaskId } from "@audit/domain/ids"
import { callApi } from "../api.ts"

export const taskByNumberQuery = (projectId: ProjectId, number: number) =>
  queryOptions({
    queryKey: ["task", "by-number", projectId, number] as const,
    queryFn: () => callApi((api) => api.tasks.byNumber({ params: { projectId, number } })),
  })

export const subtasksQuery = (taskId: TaskId) =>
  queryOptions({
    queryKey: ["task", taskId, "subtasks"] as const,
    queryFn: () => callApi((api) => api.tasks.subtasks({ params: { taskId } })),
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
