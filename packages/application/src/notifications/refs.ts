/**
 * Task notifications store the task's project and number (`projectId`, `number`), never its ref:
 * the project's name, and so its slug, can change, and only who may see the project may know it.
 * The ref (`engineering#34`) is made for each reader when they are shown the notification, from
 * the project's current slug, and left out for a reader who may not see the project.
 */
import type { ProjectId } from "@audit/domain/ids"
import { taskRef } from "@audit/domain/projects/refs"
import { Effect } from "effect"
import { ProjectReads } from "../projects/ports.ts"
import { projectSummaries } from "../projects/read.ts"

/** `payloads` with `ref` added to each task payload whose project the current actor may see. */
export const withTaskRefs = <P extends Readonly<Record<string, unknown>>>(
  payloads: ReadonlyArray<P>,
) =>
  Effect.gen(function* () {
    const named = new Set<ProjectId>()
    for (const payload of payloads) {
      if (typeof payload.projectId === "string" && typeof payload.number === "number") {
        named.add(payload.projectId as ProjectId)
      }
    }
    if (named.size === 0) return payloads
    // A purged project is not there to name.
    const live = (yield* (yield* ProjectReads).listProjects([...named])).map((row) => row.id)
    const slugs = new Map(
      (yield* projectSummaries(live)).map((summary) => [summary.id as string, summary.slug]),
    )
    return payloads.map((payload): P => {
      const slug = typeof payload.projectId === "string" ? slugs.get(payload.projectId) : null
      return slug == null || typeof payload.number !== "number"
        ? payload
        : { ...payload, ref: taskRef(slug, payload.number) }
    })
  })
