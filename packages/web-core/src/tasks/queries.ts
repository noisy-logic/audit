import type { QueryClient, QueryKey } from "@tanstack/query-core"
import { queryOptions } from "../query.ts"
import type { TaskId } from "@audit/domain/ids"
import { callApi } from "../api.ts"
import { keys, LOADED_STALE_TIME } from "../queries.ts"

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
