import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createProject } from "@audit/application/projects/commands"
import {
  createSavedFilter,
  deleteSavedFilter,
  renameSavedFilter,
} from "@audit/application/tasks/commands"
import { savedFiltersOf } from "@audit/application/tasks/queries"
import { EventBus } from "@audit/application/shared/event-bus"
import { CurrentActor } from "@audit/domain/actor"
import type { DomainEvent } from "@audit/domain/events"
import type { ProjectId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, exitAs, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { Cause, Effect, Exit, Option } from "effect"

let database: TestDatabase
let owner: Person
let other: Person
let projectId: ProjectId

const failureTag = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit)
    ? Cause.findErrorOption(exit.cause).pipe(
        Option.map((error) =>
          typeof error === "object" && error !== null && "_tag" in error
            ? String(error._tag)
            : "unknown",
        ),
        Option.getOrElse(() => "defect"),
      )
    : "success"

const trailRows = (action: string) =>
  database.superuser<Array<{ actor_id: string; details: unknown }>>`
    select actor_id, meta->'details' as details from trail_events where action = ${action}
    order by seq`

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  other = await addPerson(database, owner, "Other Person", "member")
  const project = await runAs(
    database,
    owner.actor,
  )(createProject.execute({ key: "VIEW", name: "Views", visibility: "workspace" }))
  projectId = project.id as ProjectId
}, 60_000)

afterAll(() => database.drop())

describe("renaming a saved view", () => {
  test("keeps its id and filter, records the old and new name, and tells the owner's tabs", async () => {
    const saved = await runAs(
      database,
      owner.actor,
    )(createSavedFilter.execute({ projectId, name: "Mine", filter: { priority: "high" } }))
    const published: Array<DomainEvent> = []
    const renamed = await database.runtime.runPromise(
      Effect.gen(function* () {
        const bus = yield* EventBus
        const capturing = EventBus.of({
          ...bus,
          publish: (events) => Effect.sync(() => published.push(...events)),
        })
        return yield* renameSavedFilter
          .execute({ filterId: saved.id, name: "Urgent work" })
          .pipe(Effect.provideService(EventBus, capturing))
      }).pipe(Effect.provideService(CurrentActor, owner.actor)),
    )
    expect(renamed).toEqual({ ...saved, name: "Urgent work" })
    const listed = await runAs(database, owner.actor)(savedFiltersOf(projectId))
    expect(listed.map((view) => [view.id, view.name])).toEqual([[saved.id, "Urgent work"]])
    expect([...(await trailRows("saved_filter.renamed"))]).toMatchObject([
      { actor_id: owner.userId, details: { filterId: saved.id, from: "Mine", to: "Urgent work" } },
    ])
    expect(published).toMatchObject([
      { _tag: "SavedFiltersChanged", userId: owner.userId, projectId, kind: "renamed" },
    ])
  })

  test("someone else's view is not found, and stays as it was", async () => {
    const saved = await runAs(
      database,
      owner.actor,
    )(createSavedFilter.execute({ projectId, name: "Private", filter: {} }))
    const exit = await exitAs(
      database,
      other.actor,
    )(renameSavedFilter.execute({ filterId: saved.id, name: "Taken" }))
    expect(failureTag(exit)).toBe("NotFound")
    const listed = await runAs(database, owner.actor)(savedFiltersOf(projectId))
    expect(listed.find((view) => view.id === saved.id)?.name).toBe("Private")
  })

  test("deleting is the owner's alone too", async () => {
    const saved = await runAs(
      database,
      owner.actor,
    )(createSavedFilter.execute({ projectId, name: "Gone soon", filter: {} }))
    const theirs = await exitAs(
      database,
      other.actor,
    )(deleteSavedFilter.execute({ filterId: saved.id }))
    expect(failureTag(theirs)).toBe("NotFound")
    await runAs(database, owner.actor)(deleteSavedFilter.execute({ filterId: saved.id }))
    const listed = await runAs(database, owner.actor)(savedFiltersOf(projectId))
    expect(listed.some((view) => view.id === saved.id)).toBe(false)
  })
})
