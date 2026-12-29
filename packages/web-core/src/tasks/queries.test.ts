import "../../test/dom.ts"
import { expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import type { ProjectId } from "@audit/domain/ids"
import type { TaskDetail } from "@audit/domain/tasks/schema"
// Loaded after dom.ts registers the Lingui macro mock.
const { projectAtQuery } = await import("../queries.ts")
const { findTaskByRef, taskByNumberQuery } = await import("./queries.ts")

const engineering = "p-eng" as ProjectId
const task = { id: "t-34", number: 34, title: "Fix the build" } as unknown as TaskDetail

/** What the server answered, cached: the projects and the task a person may see. */
const answered = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  queryClient.setQueryData(projectAtQuery("engineering").queryKey, {
    projectId: engineering,
    slug: "engineering",
  } as never)
  // An old slug of the renamed project leads to it.
  queryClient.setQueryData(projectAtQuery("eng").queryKey, {
    projectId: engineering,
    slug: "engineering",
  } as never)
  queryClient.setQueryData(taskByNumberQuery(engineering, 34).queryKey, task as never)
  return queryClient
}

test("a typed ref finds its task: in full anywhere, by number inside its project", async () => {
  const queryClient = answered()
  expect(await findTaskByRef(queryClient, " engineering#34 ", null)).toBe(task)
  expect(await findTaskByRef(queryClient, "Engineering#34", "ops")).toBe(task)
  expect(await findTaskByRef(queryClient, "eng#34", null)).toBe(task)
  expect(await findTaskByRef(queryClient, "#34", "engineering")).toBe(task)
})

test("no ref, a short ref outside a project, an old key or an unknown task find nothing", async () => {
  const queryClient = answered()
  expect(await findTaskByRef(queryClient, "#34", null)).toBeNull()
  expect(await findTaskByRef(queryClient, "ENG-34", null)).toBeNull()
  expect(await findTaskByRef(queryClient, "Fix the build", "engineering")).toBeNull()
  // Neither cached nor reachable: the server's refusal reads as nothing found.
  expect(await findTaskByRef(queryClient, "engineering#35", null)).toBeNull()
  expect(await findTaskByRef(queryClient, "hidden#1", null)).toBeNull()
})
