/**
 * A query that names a project first (`engineering/`, `engineering#`) searches only that project,
 * in the database, before the limit; an exact `engineering#34` comes first; `#34` reads in the
 * project the text belongs to.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createDoc } from "@audit/application/docs/commands"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { quick, search, switchDocs } from "@audit/application/search/queries"
import { createTask } from "@audit/application/tasks/commands"
import type { BoardId, DocId, EntityId, ProjectId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"

let database: TestDatabase
let owner: Person
let outsider: Person
let engineering: ProjectId
let design: ProjectId
let hidden: ProjectId
/** Task ids of engineering by number. */
const tasks = new Map<number, EntityId>()
let engineeringDoc: DocId

const as = (person: Person) => runAs(database, person.actor)

const newProject = async (name: string, visibility: "workspace" | "restricted" = "workspace") =>
  (await as(owner)(createProject.execute({ name, visibility }))).id as ProjectId

const boardOf = async (projectId: ProjectId) =>
  (await as(owner)(defaultBoardId(projectId))) as BoardId

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  outsider = await addPerson(database, owner, "Olga", "member")
  engineering = await newProject("Engineering")
  design = await newProject("Design")
  hidden = await newProject("Hidden Things", "restricted")
  const board = await boardOf(engineering)
  for (let number = 1; number <= 12; number++) {
    const task = await as(owner)(
      createTask.execute({ boardId: board, title: `Onboarding ${number}` }),
    )
    tasks.set(number, task.id as EntityId)
  }
  // More matches elsewhere than one page holds: a filter applied after the limit would lose
  // engineering's.
  const designBoard = await boardOf(design)
  for (let index = 0; index < 25; index++) {
    await as(owner)(createTask.execute({ boardId: designBoard, title: `Onboarding step ${index}` }))
    await as(owner)(createDoc.execute({ parentId: design, title: `Onboarding ${index}` }))
  }
  engineeringDoc = (
    await as(owner)(createDoc.execute({ parentId: engineering, title: "Onboarding" }))
  ).id as DocId
  await as(owner)(
    createTask.execute({ boardId: await boardOf(hidden), title: "Onboarding secret" }),
  )
}, 120_000)

afterAll(() => database.drop())

describe("a query naming a project first", () => {
  test("`engineering#` lists its tasks only, the newest first", async () => {
    const hits = await as(owner)(quick({ q: "engineering#" }))
    expect(hits.every((hit) => hit.projectId === engineering)).toBe(true)
    expect(hits[0]?.entityId).toBe(tasks.get(12)!)
  })

  test("`engineering#1` gives task 1 first, then the numbers starting with 1", async () => {
    const hits = await as(owner)(quick({ q: "Engineering#1" }))
    expect(hits.map((hit) => hit.entityId)).toEqual([1, 10, 11, 12].map((n) => tasks.get(n)!))
  })

  test("`#3` reads in the project the text belongs to, and is plain text outside one", async () => {
    const inside = await as(owner)(quick({ q: "#3", projectId: engineering }))
    expect(inside.map((hit) => hit.entityId)).toEqual([tasks.get(3)!])
    const outside = await as(owner)(quick({ q: "#3" }))
    expect(outside.map((hit) => hit.entityId)).not.toContain(tasks.get(3)!)
  })

  test("`engineering/onb` finds what is in the project, ahead of more matches elsewhere", async () => {
    const hits = await as(owner)(quick({ q: "engineering/Onboarding" }))
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.every((hit) => hit.projectId === engineering)).toBe(true)
    expect(hits.map((hit) => hit.entityId)).toContain(engineeringDoc)
  })

  test("full search: only the project, and the exact task first", async () => {
    const scoped = await as(owner)(search({ q: "engineering/Onboarding", limit: 50 }))
    expect(scoped.hits.length).toBeGreaterThan(0)
    expect(scoped.hits.every((hit) => hit.projectId === engineering)).toBe(true)
    const exact = await as(owner)(search({ q: "engineering#5" }))
    expect(exact.hits[0]?.entityId).toBe(tasks.get(5)!)
    expect(exact.hits.filter((hit) => hit.entityId === tasks.get(5)!)).toHaveLength(1)
  })

  test("the doc switcher looks only among the project's docs", async () => {
    const hits = await as(owner)(switchDocs({ q: "engineering/onboarding" }))
    expect(hits.map((hit) => hit.docId)).toEqual([engineeringDoc])
  })

  test("a project the caller may not see is plain text, never a filter", async () => {
    expect(await as(outsider)(quick({ q: "hidden-things#1" }))).toEqual([])
    const plain = await as(outsider)(search({ q: "hidden-things/Onboarding", limit: 50 }))
    expect(plain.hits.some((hit) => hit.projectId === hidden)).toBe(false)
  })
})
