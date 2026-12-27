/**
 * Folders of the docs explorer: what they hold and in which order, who sees what is inside, and
 * how creating, moving, deleting, restoring, duplicating and sharing them behaves.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  createDoc,
  grantDocAccess,
  moveDoc,
  setDocRestricted,
} from "@audit/application/docs/commands"
import {
  createFolder,
  deleteFolder,
  duplicateFolder,
  grantFolderAccess,
  moveFolder,
  moveItems,
  renameFolder,
  restoreFolder,
  revokeFolderAccess,
  setFolderRestricted,
} from "@audit/application/docs/folders"
import { getDoc, getFolder, spaceTree } from "@audit/application/docs/queries"
import { search } from "@audit/application/search/queries"
import { listTrail } from "@audit/application/trail-queries"
import { createProject } from "@audit/application/projects/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { DocId, EntityId, FolderId, ProjectId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, exitAs, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { Cause, Exit, Option } from "effect"

let database: TestDatabase
let owner: Person
let admin: Person
let member: Person
let other: Person

const space = WORKSPACE_SPACE_ID as EntityId

const failure = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined

const newFolder = (person: Person, title: string, parentId: EntityId = space) =>
  runAs(
    database,
    person.actor,
  )(createFolder.execute({ parentId, title })).then((folder) => folder.id as FolderId)

const newDoc = (person: Person, title: string, parentId: EntityId = space) =>
  runAs(
    database,
    person.actor,
  )(createDoc.execute({ parentId, title })).then((doc) => doc.id as DocId)

const restrict = (folderId: FolderId) =>
  runAs(database, owner.actor)(setFolderRestricted.execute({ folderId, restricted: true }))

/** Ids of the docs and folders `person` sees in the space. */
const seen = async (person: Person) => {
  const tree = await runAs(database, person.actor)(spaceTree())
  return new Set<string>([...tree.folders, ...tree.docs].map((item) => item.id))
}

const live = async (id: string) =>
  (
    await database.superuser<Array<{ live: boolean; parent_id: string }>>`
      select deleted_at is null as live, parent_id from entities where id = ${id}`
  )[0]

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  admin = await addPerson(database, owner, "Ada", "admin")
  member = await addPerson(database, owner, "Mia", "member")
  other = await addPerson(database, owner, "Oto", "member")
}, 60_000)

afterAll(() => database.drop())

describe("what a folder holds", () => {
  test("docs and folders share one order; a doc holds nothing", async () => {
    const folder = await newFolder(owner, "Area")
    const first = await newDoc(owner, "First", folder)
    const inner = await runAs(
      database,
      owner.actor,
    )(createFolder.execute({ parentId: folder, title: "Inner", afterId: null }))
    const last = await newDoc(owner, "Last", folder)
    const tree = await runAs(database, owner.actor)(spaceTree())
    const order = [...tree.folders, ...tree.docs]
      .filter((item) => item.parentId === folder)
      .toSorted((a, b) => (a.position < b.position ? -1 : 1))
      .map((item) => item.id)
    expect(order).toEqual([inner.id, first, last])

    const underDoc = await exitAs(
      database,
      owner.actor,
    )(createDoc.execute({ parentId: first, title: "Nested" }))
    expect(failure(underDoc)).toMatchObject({ _tag: "ValidationError", field: "parentId" })
  })

  test("a doc's breadcrumbs name the folders above it, hiding those the reader cannot see", async () => {
    const outer = await newFolder(owner, "Outer")
    const hidden = await newFolder(owner, "Hidden middle", outer)
    await restrict(hidden)
    const doc = await newDoc(owner, "Shared page", hidden)
    await runAs(
      database,
      owner.actor,
    )(
      grantDocAccess.execute({
        docId: doc,
        principalType: "user",
        principalId: member.userId,
        role: "viewer",
      }),
    )
    const detail = await runAs(database, owner.actor)(getDoc(doc))
    expect(detail.path).toEqual([
      { id: outer, title: "Outer" },
      { id: hidden, title: "Hidden middle" },
    ])
    const shared = await runAs(database, member.actor)(getDoc(doc))
    expect(shared.path).toEqual([
      { id: outer, title: "Outer" },
      { id: hidden, title: null },
    ])
    const folder = await runAs(database, owner.actor)(getFolder(hidden))
    expect(folder).toMatchObject({ myRole: "manager", path: [{ id: outer, title: "Outer" }] })
  })
})

describe("access", () => {
  test("restriction and grants on a folder flow down to everything inside", async () => {
    const folder = await newFolder(owner, "Leadership")
    const sub = await newFolder(owner, "Plans", folder)
    const doc = await newDoc(owner, "Budget", sub)
    expect([...(await seen(member))]).toEqual(expect.arrayContaining([folder, sub, doc]))

    await restrict(folder)
    const hidden = await seen(member)
    for (const id of [folder, sub, doc]) expect(hidden.has(id)).toBe(false)
    // Admins manage folders like docs, restricted or not.
    const asAdmin = await seen(admin)
    for (const id of [folder, sub, doc]) expect(asAdmin.has(id)).toBe(true)

    await runAs(
      database,
      owner.actor,
    )(
      grantFolderAccess.execute({
        folderId: folder,
        principalType: "user",
        principalId: member.userId,
        role: "viewer",
      }),
    )
    const granted = await seen(member)
    for (const id of [folder, sub, doc]) expect(granted.has(id)).toBe(true)
    const write = await exitAs(
      database,
      member.actor,
    )(createDoc.execute({ parentId: sub, title: "Not allowed" }))
    expect(failure(write)).toMatchObject({ _tag: "Forbidden" })

    await runAs(
      database,
      owner.actor,
    )(
      revokeFolderAccess.execute({
        folderId: folder,
        principalType: "user",
        principalId: member.userId,
      }),
    )
    expect((await seen(member)).has(doc)).toBe(false)
  })

  test("a move that changes who sees an item is refused until accepted", async () => {
    const open = await newFolder(owner, "Open area")
    const closed = await newFolder(owner, "Closed area")
    await restrict(closed)
    const doc = await newDoc(owner, "Moving page", open)
    const folder = await newFolder(owner, "Moving folder", open)

    for (const exit of [
      await exitAs(database, owner.actor)(moveDoc.execute({ docId: doc, parentId: closed })),
      await exitAs(
        database,
        owner.actor,
      )(moveFolder.execute({ folderId: folder, parentId: closed })),
    ]) {
      // A Conflict carrying how many people would stop and start seeing it.
      const error = failure(exit) as {
        readonly _tag: string
        readonly current: {
          readonly accessChange: { readonly gain: number; readonly lose: number }
        }
      }
      expect(error._tag).toBe("Conflict")
      expect(error.current.accessChange.gain).toBe(0)
      expect(error.current.accessChange.lose).toBeGreaterThan(0)
    }
    expect((await live(doc))?.parent_id).toBe(open)

    await runAs(
      database,
      owner.actor,
    )(
      moveItems.execute({
        items: [{ id: doc }, { id: folder }],
        parentId: closed,
        acceptAccessChange: true,
      }),
    )
    expect((await live(doc))?.parent_id).toBe(closed)
    expect((await seen(member)).has(folder)).toBe(false)

    // Within the same audience, no question is asked.
    const sibling = await newFolder(owner, "Inside closed", closed)
    await runAs(database, owner.actor)(moveDoc.execute({ docId: doc, parentId: sibling }))
  })

  test("no folder goes inside itself", async () => {
    const top = await newFolder(owner, "Top")
    const middle = await newFolder(owner, "Middle", top)
    const bottom = await newFolder(owner, "Bottom", middle)
    for (const parentId of [top, middle, bottom]) {
      const exit = await exitAs(
        database,
        owner.actor,
      )(moveFolder.execute({ folderId: top, parentId }))
      expect(failure(exit)).toMatchObject({ _tag: "ValidationError", field: "parentId" })
    }
    // The database refuses it too, whatever writes it.
    const refused =
      await database.superuser`update entities set parent_id = ${bottom} where id = ${top}`
        .then(() => "written")
        .catch(() => "refused")
    expect(refused).toBe("refused")
  })
})

describe("deleting and restoring", () => {
  test("hidden items survive a delete, moved up to the nearest folder that stays", async () => {
    const top = await newFolder(member, "Mia's plan")
    const middle = await newFolder(member, "Mia's notes", top)
    const page = await newDoc(member, "Agenda", middle)
    const hidden = await newFolder(owner, "Salaries", middle)
    await restrict(hidden)
    const hiddenChild = await newDoc(owner, "Salary bands", hidden)
    const hiddenDoc = await newDoc(owner, "Reviews", middle)
    await runAs(
      database,
      owner.actor,
    )(setDocRestricted.execute({ docId: hiddenDoc, restricted: true }))

    const deleted = await runAs(database, member.actor)(deleteFolder.execute({ folderId: top }))
    expect(deleted).toEqual({ folderId: top, removed: 2 })

    for (const id of [top, middle, page]) expect((await live(id))?.live).toBe(false)
    expect(await live(hidden)).toEqual({ live: true, parent_id: space })
    expect(await live(hiddenDoc)).toEqual({ live: true, parent_id: space })
    expect(await live(hiddenChild)).toEqual({ live: true, parent_id: hidden })
    const [moved] = await database.superuser<Array<{ to: string }>>`
      select meta->'details'->>'to' as to from trail_events
      where action = 'folder.move' and entity_id = ${hidden}`
    expect(moved?.to).toBe(space)

    // Restored as it was deleted: the folder, what was inside, nothing more.
    const restored = await runAs(database, member.actor)(restoreFolder.execute({ folderId: top }))
    expect(restored.id).toBe(top)
    for (const id of [top, middle, page]) expect((await live(id))?.live).toBe(true)
    expect((await live(hidden))?.parent_id).toBe(space)
  })

  test("a folder holding a visible item the actor cannot delete is refused", async () => {
    const folder = await newFolder(member, "Mia's draft")
    await newDoc(owner, "Owner's section", folder)
    const exit = await exitAs(database, member.actor)(deleteFolder.execute({ folderId: folder }))
    expect(failure(exit)).toMatchObject({ _tag: "Forbidden" })
    expect((await live(folder))?.live).toBe(true)
  })

  test("only someone who could delete it restores it", async () => {
    const folder = await newFolder(owner, "Archive")
    await runAs(database, owner.actor)(deleteFolder.execute({ folderId: folder }))
    const exit = await exitAs(database, other.actor)(restoreFolder.execute({ folderId: folder }))
    expect(failure(exit)).toMatchObject({ _tag: "Forbidden" })
  })
})

describe("duplicating", () => {
  test("copies what the actor sees, with the same restriction and grants", async () => {
    const folder = await newFolder(owner, "Templates")
    const page = await newDoc(owner, "Weekly", folder)
    const secret = await newFolder(owner, "Private", folder)
    await restrict(secret)
    await newDoc(owner, "Inside private", secret)
    await runAs(
      database,
      owner.actor,
    )(
      grantFolderAccess.execute({
        folderId: secret,
        principalType: "user",
        principalId: member.userId,
        role: "viewer",
      }),
    )

    const copy = await runAs(database, owner.actor)(duplicateFolder.execute({ folderId: folder }))
    expect(copy.folder.title).toBe("Templates 1")
    expect(copy.copied).toBe(3)
    const tree = await runAs(database, owner.actor)(spaceTree())
    const inCopy = [...tree.folders, ...tree.docs].filter(
      (item) => item.parentId === copy.folder.id,
    )
    expect(inCopy.map((item) => item.title).toSorted()).toEqual(["Private", "Weekly"])
    const copiedSecret = tree.folders.find(
      (item) => item.parentId === copy.folder.id && item.title === "Private",
    )!
    expect(copiedSecret.restricted).toBe(true)
    expect((await seen(other)).has(copiedSecret.id)).toBe(false)
    expect((await seen(member)).has(copiedSecret.id)).toBe(true)
    expect(inCopy.some((item) => item.id === page)).toBe(false)

    // A second copy takes the next free name.
    const again = await runAs(database, owner.actor)(duplicateFolder.execute({ folderId: folder }))
    expect(again.folder.title).toBe("Templates 2")
  })
})

describe("folders as items", () => {
  test("found by search, opened by their link, recorded on the trail", async () => {
    const project = await runAs(
      database,
      owner.actor,
    )(createProject.execute({ key: "FLD", name: "Folders" }))
    const folder = await newFolder(owner, "Quarterly reports", project.id as ProjectId)
    await runAs(database, owner.actor)(renameFolder.execute({ folderId: folder, title: "Reports" }))
    const results = await runAs(database, member.actor)(search({ q: "Reports" }))
    const hit = results.hits.find((candidate) => candidate.entityId === folder)
    expect(hit).toMatchObject({ type: "folder", url: `/p/FLD/docs?folder=${folder}` })

    const page = await runAs(database, owner.actor)(listTrail({ entityId: folder }))
    expect(page.events.map((event) => [event.action, event.entityType])).toEqual([
      ["folder.rename", "folder"],
      ["folder.create", "folder"],
    ])
  })
})
