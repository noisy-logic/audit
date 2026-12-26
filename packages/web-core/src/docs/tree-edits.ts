/**
 * The explorer's optimistic edits: what a create, rename, move, delete, restore or restriction
 * does to a cached `DocTree`, computed as the server computes it (the same fractional positions,
 * the same placement after `afterId`, the same project on everything a folder carries along), so
 * the tree shows the result at once and the server's answer replaces it without a jump. Unchanged
 * nodes keep their objects, so the explorer re-sorts only the folders an edit touched.
 */
import {
  type DocNode,
  type DocTree,
  type FolderNode,
  WORKSPACE_SPACE_ID,
} from "@audit/domain/docs/schema"
import type { DocId, EntityId, FolderId, ProjectId, UserId } from "@audit/domain/ids"
import { keyBetween } from "@audit/domain/ordering"

export type TreeNode = FolderNode | DocNode

/** Several items placed in one folder, project or the space, in order, after `afterId`. */
export interface MovePlan {
  readonly ids: ReadonlyArray<EntityId>
  readonly parentId: EntityId
  /** Place after this sibling; `null` first; omitted last. */
  readonly afterId?: EntityId | null | undefined
}

export type TreeEdit =
  | {
      readonly type: "create"
      readonly kind: "folder" | "doc"
      /** A temporary id until the server's node replaces it. */
      readonly id: EntityId
      readonly parentId: EntityId
      readonly title: string
      readonly afterId?: EntityId | null | undefined
      readonly by: UserId | null
      readonly at: Date
    }
  | { readonly type: "rename"; readonly id: EntityId; readonly title: string }
  | { readonly type: "restrict"; readonly id: EntityId; readonly restricted: boolean }
  | {
      readonly type: "move"
      readonly plan: MovePlan
      /** The moving items and what is inside them, from every cached tree. */
      readonly nodes: ReadonlyMap<string, TreeNode>
    }
  | { readonly type: "delete"; readonly ids: ReadonlyArray<EntityId> }
  /** Puts nodes back (a delete's undo) or in (the server's answer), replacing equal ids. */
  | { readonly type: "put"; readonly nodes: ReadonlyArray<TreeNode>; readonly drop?: EntityId }

export const isFolderNode = (node: TreeNode): node is FolderNode => "daily" in node

/** The project of an item placed under `parentId` in a tree of `scope`. */
const projectUnder = (
  tree: DocTree,
  scope: EntityId,
  parentId: EntityId,
): ProjectId | null | undefined => {
  const folder = tree.folders.find((candidate) => candidate.id === parentId)
  if (folder !== undefined) return folder.projectId
  if (parentId !== scope) return undefined
  return scope === WORKSPACE_SPACE_ID ? null : (scope as ProjectId)
}

const nodesOf = (tree: DocTree): ReadonlyArray<TreeNode> => [...tree.folders, ...tree.docs]

const comparePosition = (a: TreeNode, b: TreeNode) =>
  a.position < b.position
    ? -1
    : a.position > b.position
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0

/** `positionAmong` of the server, over the siblings the tree holds. */
export const positionAfter = (
  siblings: ReadonlyArray<TreeNode>,
  afterId: EntityId | null | undefined,
): string => {
  const sorted = siblings.toSorted(comparePosition)
  const first = sorted[0]?.position ?? null
  const last = sorted.at(-1)?.position ?? null
  if (afterId === undefined) return keyBetween(last, null)
  if (afterId === null) return keyBetween(null, first)
  const index = sorted.findIndex((sibling) => sibling.id === afterId)
  if (index === -1) return keyBetween(last, null)
  const after = sorted[index]!.position
  const next = sorted.slice(index + 1).find((sibling) => sibling.position !== after)
  return keyBetween(after, next?.position ?? null)
}

const split = (nodes: ReadonlyArray<TreeNode>): DocTree => {
  const folders: FolderNode[] = []
  const docs: DocNode[] = []
  for (const node of nodes) {
    if (isFolderNode(node)) folders.push(node)
    else docs.push(node)
  }
  return { folders, docs }
}

/** Ids of `ids` and of everything inside them among `nodes`. */
const withInside = (nodes: ReadonlyArray<TreeNode>, ids: ReadonlyArray<string>): Set<string> => {
  const out = new Set(ids)
  const childrenOf = new Map<string, string[]>()
  for (const node of nodes) {
    const list = childrenOf.get(node.parentId)
    if (list === undefined) childrenOf.set(node.parentId, [node.id])
    else list.push(node.id)
  }
  const stack = [...ids]
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    for (const child of childrenOf.get(id) ?? []) {
      if (out.has(child)) continue
      out.add(child)
      stack.push(child)
    }
  }
  return out
}

const replace = (tree: DocTree, id: EntityId, change: (node: TreeNode) => TreeNode): DocTree => {
  const folderAt = tree.folders.findIndex((folder) => folder.id === id)
  if (folderAt !== -1) {
    return {
      ...tree,
      folders: tree.folders.with(folderAt, change(tree.folders[folderAt]!) as FolderNode),
    }
  }
  const docAt = tree.docs.findIndex((doc) => doc.id === id)
  if (docAt === -1) return tree
  return { ...tree, docs: tree.docs.with(docAt, change(tree.docs[docAt]!) as DocNode) }
}

const createNode = (
  edit: Extract<TreeEdit, { type: "create" }>,
  projectId: ProjectId | null,
  position: string,
): TreeNode => {
  const shared = {
    parentId: edit.parentId,
    projectId,
    title: edit.title,
    position,
    restricted: false,
    personal: false,
    createdBy: edit.by,
    createdAt: edit.at,
    updatedAt: edit.at,
    version: 1,
  }
  if (edit.kind === "folder") return { ...shared, id: edit.id as FolderId, daily: false }
  return {
    ...shared,
    id: edit.id as DocId,
    icon: null,
    reviewEveryDays: null,
    ownerUserId: null,
    verifiedAt: null,
    lastEditedAt: null,
    dailyDate: null,
    properties: {},
    aliases: [],
  }
}

/**
 * Moves `plan.ids` one after the other, as the server's `moveItems` does: each lands after the one
 * before it. Items of another tree come in from `nodes`; items going to another tree leave this
 * one; everything inside a moved folder follows it, into its project.
 */
const move = (
  tree: DocTree,
  scope: EntityId,
  plan: MovePlan,
  nodes: ReadonlyMap<string, TreeNode>,
): DocTree => {
  const all = new Map<string, TreeNode>()
  for (const node of nodesOf(tree)) all.set(node.id, node)
  const moving = withInside([...nodes.values(), ...all.values()], plan.ids)
  // A folder never moves into itself; the server refuses it.
  if (moving.has(plan.parentId)) return tree
  const projectId = projectUnder(tree, scope, plan.parentId)
  if (projectId === undefined) {
    // The target is not in this tree: what moves leaves it.
    if (![...moving].some((id) => all.has(id))) return tree
    return split([...all.values()].filter((node) => !moving.has(node.id)))
  }
  for (const id of moving) {
    const node = all.get(id) ?? nodes.get(id)
    if (node === undefined) continue
    if (node.projectId !== projectId) all.set(id, { ...node, projectId })
    else if (!all.has(id)) all.set(id, node)
  }
  let afterId = plan.afterId
  for (const id of plan.ids) {
    const node = all.get(id)
    if (node === undefined) continue
    const siblings = [...all.values()].filter((sibling) => sibling.parentId === plan.parentId)
    const position = positionAfter(siblings, afterId)
    all.set(id, { ...node, parentId: plan.parentId, position })
    afterId = id
  }
  return split([...all.values()])
}

/** `edit` applied to the tree of `scope` (a project id, or the space's). */
export const applyEdit = (tree: DocTree, scope: EntityId, edit: TreeEdit): DocTree => {
  switch (edit.type) {
    case "create": {
      const projectId = projectUnder(tree, scope, edit.parentId)
      if (projectId === undefined) return tree
      const siblings = nodesOf(tree).filter((node) => node.parentId === edit.parentId)
      const node = createNode(edit, projectId, positionAfter(siblings, edit.afterId))
      return isFolderNode(node)
        ? { ...tree, folders: [...tree.folders, node] }
        : { ...tree, docs: [...tree.docs, node] }
    }
    case "rename":
      return replace(tree, edit.id, (node) => ({ ...node, title: edit.title }))
    case "restrict":
      return replace(tree, edit.id, (node) => ({ ...node, restricted: edit.restricted }))
    case "move":
      return move(tree, scope, edit.plan, edit.nodes)
    case "delete": {
      const gone = withInside(nodesOf(tree), edit.ids)
      return {
        folders: tree.folders.filter((folder) => !gone.has(folder.id)),
        docs: tree.docs.filter((doc) => !gone.has(doc.id)),
      }
    }
    case "put": {
      const project = scope === WORKSPACE_SPACE_ID ? null : (scope as ProjectId)
      const present = new Set<string>(nodesOf(tree).map((node) => node.id))
      const ids = new Set<string>(edit.nodes.map((node) => node.id))
      if (edit.drop !== undefined) ids.add(edit.drop)
      const kept = nodesOf(tree).filter((node) => !ids.has(node.id))
      const folders = new Map<string, FolderNode>()
      for (const node of kept) if (isFolderNode(node)) folders.set(node.id, node)
      // A node lands under this tree's top level or one of its folders, taking that project (a
      // folder may have moved to another project since the node was read); a node already here
      // under a folder the reader cannot see stays. Parents land before what they hold.
      const incoming: TreeNode[] = []
      let pending = [...edit.nodes]
      for (let placed = true; placed;) {
        placed = false
        const waiting: TreeNode[] = []
        for (const node of pending) {
          const parent = folders.get(node.parentId)
          const projectId =
            node.parentId === scope
              ? project
              : parent !== undefined
                ? parent.projectId
                : present.has(node.id) && node.projectId === project
                  ? project
                  : undefined
          if (projectId === undefined) {
            waiting.push(node)
            continue
          }
          const landed = node.projectId === projectId ? node : { ...node, projectId }
          incoming.push(landed)
          if (isFolderNode(landed)) folders.set(landed.id, landed)
          placed = true
        }
        pending = waiting
      }
      if (incoming.length === 0 && kept.length === tree.folders.length + tree.docs.length) {
        return tree
      }
      return split([...kept, ...incoming])
    }
  }
}

/** The nodes of `ids` and of everything inside them, for a move's `nodes` or a delete's undo. */
export const subtreeNodes = (
  tree: DocTree,
  ids: ReadonlyArray<EntityId>,
): ReadonlyArray<TreeNode> => {
  const nodes = nodesOf(tree)
  const inside = withInside(nodes, ids)
  return nodes.filter((node) => inside.has(node.id))
}
