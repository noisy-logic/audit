/**
 * The explorer's optimistic edits (`@audit/web-core/docs/tree-edits`) against the server: on a few
 * hundred random creates, renames, moves of one or several items, restrictions, deletes and their
 * undo, the tree the client shows before the answer must be the tree the server then lists, item
 * for item (kind, folder, project, title, restriction) and in the same order in every folder.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  createDoc,
  deleteDoc,
  renameDoc,
  restoreDoc,
  setDocRestricted,
} from "@audit/application/docs/commands"
import {
  createFolder,
  deleteFolder,
  moveItems,
  renameFolder,
  restoreFolder,
  setFolderRestricted,
} from "@audit/application/docs/folders"
import { projectTree, spaceTree } from "@audit/application/docs/queries"
import { createProject } from "@audit/application/projects/commands"
import { type DocTree, WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { DocId, EntityId, FolderId, ProjectId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import {
  applyEdit,
  subtreeNodes,
  type TreeEdit,
  type TreeNode,
} from "@audit/web-core/docs/tree-edits"
import { buildExplorerTree, childrenOf, ROOT } from "@audit/web-core/docs/tree"

const SEED = Number(process.env.EXPLORER_OPTIMISTIC_SEED ?? 20261226)
const STEPS = 300
const space = WORKSPACE_SPACE_ID as EntityId

let database: TestDatabase
let owner: Person
let project: EntityId

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  const created = await runAs(
    database,
    owner.actor,
  )(createProject.execute({ key: "OPT", name: "Optimistic" }))
  project = created.id as EntityId
}, 60_000)

afterAll(() => database.drop())

/** Deterministic PRNG so a failing seed reproduces. */
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/**
 * What the explorer shows of a tree: each item's kind, folder, project, title and restriction,
 * and its place among its siblings. Temporary ids read as the server's through `rename`.
 */
const shown = (tree: DocTree, rename: ReadonlyMap<string, string> = new Map()) => {
  const explorer = buildExplorerTree(tree)
  const as = (id: string) => rename.get(id) ?? id
  const rows: string[] = []
  for (const [parent, list] of explorer.children) {
    list.forEach((item, index) => {
      const node = item.node
      rows.push(
        [
          as(item.id),
          item.kind,
          parent === ROOT ? node.parentId : as(parent),
          node.projectId,
          node.title,
          node.restricted,
          index,
        ].join("|"),
      )
    })
  }
  return rows.toSorted()
}

test("every optimistic edit shows what the server then lists", async () => {
  const next = rng(SEED)
  const as = runAs(database, owner.actor)
  const pick = <T>(list: ReadonlyArray<T>): T => list[Math.floor(next() * list.length)]!
  const read = async () => ({
    [space]: await as(spaceTree()),
    [project]: await as(projectTree(project as ProjectId)),
  })
  const scopes = [space, project]
  let counter = 0
  let lastDeleted: { kind: "doc" | "folder"; id: EntityId; nodes: ReadonlyArray<TreeNode> } | null =
    null
  const counts: Record<string, number> = {}

  for (let step = 0; step < STEPS; step++) {
    const trees = await read()
    const both: DocTree = {
      folders: scopes.flatMap((scope) => trees[scope]!.folders),
      docs: scopes.flatMap((scope) => trees[scope]!.docs),
    }
    const nodes: ReadonlyArray<TreeNode> = [...both.folders, ...both.docs]
    const folders = both.folders.map((folder) => folder.id as EntityId)
    const explorer = buildExplorerTree(both)
    const projectOf = (parentId: EntityId) =>
      parentId === space
        ? null
        : parentId === project
          ? project
          : (nodes.find((node) => node.id === parentId)?.projectId ?? null)
    const listOf = (parentId: EntityId) =>
      childrenOf(explorer, scopes.includes(parentId) ? ROOT : parentId).filter(
        (item) => !scopes.includes(parentId) || item.node.parentId === parentId,
      )
    const roll = next()
    let edit: TreeEdit
    let run: () => Promise<{ readonly id: string } | void>
    let kind: string
    if (lastDeleted !== null && roll < 0.08) {
      const deleted = lastDeleted
      lastDeleted = null
      kind = "undo"
      edit = { type: "put", nodes: deleted.nodes }
      run = () =>
        deleted.kind === "doc"
          ? as(restoreDoc.execute({ docId: deleted.id as DocId }))
          : as(restoreFolder.execute({ folderId: deleted.id as FolderId }))
    } else if (nodes.length < 6 || roll < 0.35) {
      const itemKind = next() < 0.4 ? "folder" : "doc"
      const parentId = next() < 0.3 || folders.length === 0 ? pick(scopes) : pick(folders)
      const siblings = listOf(parentId)
      const afterRoll = next()
      const afterId =
        afterRoll < 0.3
          ? undefined
          : afterRoll < 0.45 || siblings.length === 0
            ? null
            : pick(siblings).id
      const title = `${itemKind} ${counter++}`
      kind = `create ${itemKind}`
      edit = {
        type: "create",
        kind: itemKind,
        id: crypto.randomUUID() as EntityId,
        parentId,
        title,
        afterId,
        by: null,
        at: new Date(),
      }
      const input = { parentId, title, ...(afterId === undefined ? {} : { afterId }) }
      run = () =>
        itemKind === "folder" ? as(createFolder.execute(input)) : as(createDoc.execute(input))
    } else if (roll < 0.5) {
      const node = pick(nodes)
      const title = next() < 0.3 ? node.title.toUpperCase() : `renamed ${counter++}`
      kind = "rename"
      edit = { type: "rename", id: node.id, title }
      run = () =>
        "daily" in node
          ? as(renameFolder.execute({ folderId: node.id, title }))
          : as(renameDoc.execute({ docId: node.id, title }))
    } else if (roll < 0.58) {
      const node = pick(nodes)
      const restricted = !node.restricted
      kind = "restrict"
      edit = { type: "restrict", id: node.id, restricted }
      run = () =>
        "daily" in node
          ? as(setFolderRestricted.execute({ folderId: node.id, restricted }))
          : as(setDocRestricted.execute({ docId: node.id, restricted }))
    } else if (roll < 0.88) {
      const count = 1 + Math.floor(next() * 3)
      const ids = [...new Set(Array.from({ length: count }, () => pick(nodes).id as EntityId))]
      const inside = new Set<string>(subtreeNodes(both, ids).map((node) => node.id))
      const targets = [...scopes, ...folders.filter((folder) => !inside.has(folder))]
      const parentId = pick(targets)
      const siblings = listOf(parentId).filter((item) => !ids.includes(item.id))
      const afterRoll = next()
      const afterId =
        afterRoll < 0.3
          ? undefined
          : afterRoll < 0.45 || siblings.length === 0
            ? null
            : pick(siblings).id
      const crossing = ids.some(
        (id) => nodes.find((node) => node.id === id)?.projectId !== projectOf(parentId),
      )
      kind = crossing ? "move across" : ids.length === 1 ? "move one" : "move several"
      edit = {
        type: "move",
        plan: { ids, parentId, afterId },
        nodes: new Map(subtreeNodes(both, ids).map((node) => [node.id, node])),
      }
      run = () =>
        as(
          moveItems.execute({
            items: ids.map((id) => ({ id })),
            parentId,
            ...(afterId === undefined ? {} : { afterId }),
            acceptAccessChange: true,
          }),
        ).then(() => undefined)
    } else {
      const node = pick(nodes)
      const itemKind = "daily" in node ? "folder" : "doc"
      kind = `delete ${itemKind}`
      edit = { type: "delete", ids: [node.id] }
      lastDeleted = { kind: itemKind, id: node.id, nodes: subtreeNodes(both, [node.id]) }
      run = () =>
        itemKind === "folder"
          ? as(deleteFolder.execute({ folderId: node.id as FolderId })).then(() => undefined)
          : as(deleteDoc.execute({ docId: node.id as DocId }))
    }

    const answer = await run()
    const after = await read()
    const rename = new Map<string, string>()
    if (edit.type === "create" && answer !== undefined) rename.set(edit.id, answer.id)
    counts[kind] = (counts[kind] ?? 0) + 1
    for (const scope of scopes) {
      const optimistic = applyEdit(trees[scope]!, scope, edit)
      const expected = shown(after[scope]!)
      const actual = shown(optimistic, rename)
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        expect({ step, seed: SEED, scope, kind, edit, shown: actual }).toEqual({
          step,
          seed: SEED,
          scope,
          kind,
          edit,
          shown: expected,
        })
      }
    }
  }
  // Every kind of edit ran, several times.
  for (const kind of [
    "create doc",
    "create folder",
    "rename",
    "restrict",
    "move one",
    "move several",
    "move across",
    "delete doc",
    "delete folder",
    "undo",
  ]) {
    expect(counts[kind] ?? 0).toBeGreaterThan(2)
  }
}, 120_000)
