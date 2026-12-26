/**
 * Sibling order of docs: positions are fractional-index keys compared byte by byte, placements in
 * one list run one at a time, and the migration that re-keys lists holding duplicate positions.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { readdir } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { createDoc, moveDoc } from "@audit/application/docs/commands"
import { createFolder, moveItems } from "@audit/application/docs/folders"
import { projectTree, spaceTree } from "@audit/application/docs/queries"
import { createProject } from "@audit/application/projects/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { DocId, EntityId, ProjectId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { exitAs, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { Cause, Exit } from "effect"

let database: TestDatabase
let owner: Person

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
}, 30_000)

afterAll(() => database.drop())

const as = () => runAs(database, owner.actor)

let projects = 0
const newProject = async () => {
  projects++
  const project = await as()(
    createProject.execute({
      key: `ORD${String.fromCharCode(64 + projects)}`,
      name: `Order ${projects}`,
      visibility: "workspace",
    }),
  )
  return project.id as ProjectId
}

const newDoc = async (parentId: string, title: string) =>
  (await as()(createDoc.execute({ parentId: parentId as EntityId, title }))).id as DocId

const newFolder = async (parentId: string, title: string) =>
  (await as()(createFolder.execute({ parentId: parentId as EntityId, title }))).id

/** Byte order, as keys compare; ties by id. */
const byPosition = (
  a: { readonly position: string; readonly id: string },
  b: { readonly position: string; readonly id: string },
) => (a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : 1)

/** Titles of the live docs and folders directly under `parentId`, in the order the tree shows them. */
const childTitles = async (projectId: ProjectId, parentId: string) => {
  const tree = await as()(projectTree(projectId))
  return [...tree.folders, ...tree.docs]
    .filter((item) => item.parentId === parentId)
    .toSorted(byPosition)
    .map((item) => item.title)
}

const positionsUnder = async (parentId: string) =>
  (
    await database.superuser<Array<{ position: string }>>`
      select d.position from docs d join entities e on e.id = d.id
      where e.parent_id = ${parentId} and e.deleted_at is null`
  ).map((row) => row.position)

describe("sibling order", () => {
  test("docs created one after another each go last, with distinct keys", async () => {
    const projectId = await newProject()
    for (const title of ["One", "Two", "Three", "Four"]) await newDoc(projectId, title)
    expect(await childTitles(projectId, projectId)).toEqual(["One", "Two", "Three", "Four"])
    const positions = await positionsUnder(projectId)
    expect(new Set(positions).size).toBe(4)
  })

  test("moving A into B, A1 after A, then A2 after A1 keeps that order", async () => {
    const projectId = await newProject()
    const a = await newDoc(projectId, "A")
    const b = await newFolder(projectId, "B")
    const a1 = await newDoc(projectId, "A1")
    const a2 = await newDoc(projectId, "A2")
    await as()(moveDoc.execute({ docId: a, parentId: b }))
    await as()(moveDoc.execute({ docId: a1, parentId: b, afterId: a }))
    await as()(moveDoc.execute({ docId: a2, parentId: b, afterId: a1 }))
    expect(await childTitles(projectId, b)).toEqual(["A", "A1", "A2"])
  })

  test("a move after a doc that shares its key with the next sibling succeeds", async () => {
    const projectId = await newProject()
    const first = await newDoc(projectId, "First")
    const second = await newDoc(projectId, "Second")
    const third = await newDoc(projectId, "Third")
    const moved = await newDoc(projectId, "Moved")
    // As lists written before keys were compared byte by byte hold them.
    await database.superuser`update docs set position = 'l' where id in ${database.superuser([first, second])}`
    await database.superuser`update docs set position = 't' where id = ${third}`
    await as()(moveDoc.execute({ docId: moved, parentId: projectId, afterId: first }))
    const titles = await childTitles(projectId, projectId)
    expect(titles.indexOf("Moved")).toBeLessThan(titles.indexOf("Third"))
    expect(titles.indexOf("Moved")).toBeGreaterThan(titles.indexOf("First"))
  })

  test("concurrent creates and moves into one parent never share a key", async () => {
    const projectId = await newProject()
    const folder = await newFolder(projectId, "Folder")
    const loose = await Promise.all(
      Array.from({ length: 6 }, (_, at) => newDoc(projectId, `Loose ${at}`)),
    )
    await Promise.all([
      ...Array.from({ length: 12 }, (_, at) => newDoc(folder, `Created ${at}`)),
      ...loose.map((docId) => as()(moveDoc.execute({ docId, parentId: folder }))),
    ])
    const positions = await positionsUnder(folder)
    expect(positions).toHaveLength(18)
    expect(new Set(positions).size).toBe(18)
  })
})

describe("moving several docs and folders", () => {
  test("they land in the given order after the target", async () => {
    const projectId = await newProject()
    const target = await newFolder(projectId, "Target")
    const anchor = await newDoc(target, "Anchor")
    await newDoc(target, "Tail")
    const x = await newDoc(projectId, "X")
    const y = await newFolder(projectId, "Y")
    await as()(
      moveItems.execute({ items: [{ id: y }, { id: x }], parentId: target, afterId: anchor }),
    )
    expect(await childTitles(projectId, target)).toEqual(["Anchor", "Y", "X", "Tail"])
  })

  test("two moves of the same docs in opposite orders wait for each other, never deadlock", async () => {
    const projectId = await newProject()
    const left = await newFolder(projectId, "Left")
    const right = await newFolder(projectId, "Right")
    const docs = await Promise.all(["A", "B", "C", "D", "E", "F"].map((t) => newDoc(projectId, t)))
    const deadlocks = async () =>
      Number(
        (
          await database.superuser<Array<{ n: string }>>`
            select deadlocks as n from pg_stat_database where datname = current_database()`
        )[0]?.n,
      )
    const before = await deadlocks()
    for (let round = 0; round < 4; round++) {
      const exits = await Promise.all([
        exitAs(
          database,
          owner.actor,
        )(moveItems.execute({ items: docs.map((id) => ({ id })), parentId: left })),
        exitAs(
          database,
          owner.actor,
        )(
          moveItems.execute({
            items: docs.toReversed().map((id) => ({ id })),
            parentId: right,
          }),
        ),
      ])
      expect(exits.map((exit) => exit._tag)).toEqual(["Success", "Success"])
    }
    // Postgres resolves a deadlock by failing one side (which a retry may hide): none may occur.
    await database.superuser`select pg_stat_force_next_flush()`
    expect(await deadlocks()).toBe(before)
  })

  test("one stale doc leaves every doc where it was", async () => {
    const projectId = await newProject()
    const target = await newFolder(projectId, "Target")
    const x = await newDoc(projectId, "X")
    const y = await newDoc(projectId, "Y")
    const exit = await exitAs(
      database,
      owner.actor,
    )(moveItems.execute({ items: [{ id: x }, { id: y, version: 99 }], parentId: target }))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      expect(Cause.squash(exit.cause)).toMatchObject({ _tag: "Conflict" })
    }
    expect(await childTitles(projectId, projectId)).toEqual(["Target", "X", "Y"])
    expect(await childTitles(projectId, target)).toEqual([])
  })
})

describe("the position re-key migration", () => {
  const migration = async () => {
    const folder = fileURLToPath(new URL("../../db/drizzle/", import.meta.url))
    const name = (await readdir(folder)).find((entry) => entry.endsWith("_doc_position_keys"))
    expect(name).toBeDefined()
    return Bun.file(`${folder}${name}/migration.sql`).text()
  }

  /** Every doc's id and position under `parentId`, deleted ones included, by id. */
  const keysUnder = async (parentId: string) =>
    new Map(
      (
        await database.superuser<Array<{ id: string; position: string }>>`
          select d.id, d.position from docs d join entities e on e.id = d.id
          where e.parent_id = ${parentId}`
      ).map((row) => [row.id, row.position]),
    )

  test("gives duplicate positions distinct keys in the order shown before, and leaves sound lists alone", async () => {
    const projectId = await newProject()
    const root = ["Alpha", "Beta", "Gamma", "Delta"]
    const rootIds: DocId[] = []
    for (const title of root) rootIds.push(await newDoc(projectId, title))
    const folder = await newFolder(projectId, "Folder")
    const nested: DocId[] = []
    for (const title of ["N1", "N2", "N3"]) nested.push(await newDoc(folder, title))
    const sub = await newFolder(projectId, "Sub")
    const deeper: DocId[] = []
    for (const title of ["D1", "D2"]) deeper.push(await newDoc(sub, title))
    const sound = await newProject()
    for (const title of ["S1", "S2", "S3"]) await newDoc(sound, title)
    const spaceTitles = ["Space one", "Space two", "Space three"]
    const spaceIds: DocId[] = []
    for (const title of spaceTitles) spaceIds.push(await newDoc(WORKSPACE_SPACE_ID, title))

    // Duplicates as the old placement wrote them: the first doc 'V', every later one 'l'. A bad
    // key ('a0' ends in the zero digit) also gets its list re-keyed.
    const sql = database.superuser
    await sql`update docs set position = 'V' where id = ${rootIds[0]!}`
    await sql`update docs set position = 'l' where id in ${sql(rootIds.slice(1))}`
    // Byte order puts 'B' before 'l': Gamma ends up before Beta and Delta.
    await sql`update docs set position = 'B' where id = ${rootIds[2]!}`
    await sql`update docs set position = 'l' where id in ${sql(nested)}`
    await sql`update docs set position = 'a0' where id = ${deeper[1]!}`
    await sql`update docs set position = 'V' where id in ${sql(spaceIds)}`
    const soundBefore = await keysUnder(sound)

    await sql.unsafe(await migration())

    const docTitles = async (parentId: string) =>
      (await as()(projectTree(projectId))).docs
        .filter((doc) => doc.parentId === parentId)
        .map((doc) => doc.title)
    expect(await docTitles(projectId)).toEqual(["Gamma", "Alpha", "Beta", "Delta"])
    expect(await docTitles(folder)).toEqual(["N1", "N2", "N3"])
    expect(await docTitles(sub)).toEqual(["D1", "D2"])
    const space = (await as()(spaceTree())).docs.filter((doc) => spaceTitles.includes(doc.title))
    expect(space.map((doc) => doc.title)).toEqual(spaceTitles)
    for (const parentId of [projectId, folder, sub, WORKSPACE_SPACE_ID]) {
      const keys = [...(await keysUnder(parentId)).values()]
      expect(new Set(keys).size).toBe(keys.length)
      for (const key of keys) expect(key).toMatch(/^[0-9A-Za-z]*[1-9A-Za-z]$/)
    }
    expect(await keysUnder(sound)).toEqual(soundBefore)

    // Placing after the re-keyed docs works again.
    const after = await newDoc(folder, "N4")
    await as()(moveDoc.execute({ docId: after, parentId: folder, afterId: nested[0]! }))
    expect(await childTitles(projectId, folder)).toEqual(["N1", "N4", "N2", "N3"])
  })
})
