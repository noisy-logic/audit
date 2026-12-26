/**
 * The explorer's writes as mutation options over a query-core client. Each shows at once in every
 * cached tree (the space's and each project's), is replaced by the server's answer, and is rolled
 * back if the server refuses it. A move that changes who can see something is not an error to
 * show: it becomes the data of a confirmation, with the move to send again once accepted.
 */
import { plural, t } from "@lingui/core/macro"
import type { QueryClient, QueryKey } from "@tanstack/query-core"
import { type AccessChange, type DocTree, WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { DocId, EntityId, FolderId, UserId } from "@audit/domain/ids"
import type { PrincipalInput, RevokeAccessInput } from "@audit/domain/projects/schema"
import { ApiError, callApi } from "../api.ts"
import { errorKind } from "../errors.ts"
import { mutationOptions } from "../query.ts"
import { toast } from "../toast.ts"
import { docKeys } from "./queries.ts"
import {
  applyEdit,
  isFolderNode,
  type MovePlan,
  subtreeNodes,
  type TreeEdit,
  type TreeNode,
} from "./tree-edits.ts"

type ItemKind = "folder" | "doc"

/** The scope a cached tree lists, read from its key (`docKeys.space`, `docKeys.project`). */
const scopeOf = (key: QueryKey): EntityId | undefined =>
  key[0] !== "docs"
    ? undefined
    : key[1] === "space"
      ? WORKSPACE_SPACE_ID
      : key[1] === "project" && typeof key[2] === "string"
        ? (key[2] as EntityId)
        : undefined

/** Every cached doc tree with its scope. */
const cachedTrees = (queryClient: QueryClient) =>
  queryClient.getQueriesData<DocTree>({ queryKey: ["docs"] }).flatMap(([key, tree]) => {
    const scope = scopeOf(key)
    return scope === undefined || tree === undefined ? [] : [{ key, scope, tree }]
  })

/** One cached tree before and after an optimistic edit. */
interface Edited {
  readonly key: QueryKey
  readonly before: DocTree
  readonly after: DocTree
}

/** Applies `edit` to every cached tree; returns what changed, for `rollback`. */
export const editTrees = (queryClient: QueryClient, edit: TreeEdit): ReadonlyArray<Edited> =>
  cachedTrees(queryClient).flatMap(({ key, scope, tree }) => {
    const next = applyEdit(tree, scope, edit)
    if (next === tree) return []
    // Structural sharing may store another object than `next`: keep the one stored.
    const after = queryClient.setQueryData<DocTree>(key, next) ?? next
    return [{ key, before: tree, after }]
  })

/**
 * Undoes optimistic edits: a tree still showing the edit gets its earlier state back; one changed
 * since (a realtime patch, a refetch) is fetched again instead of being overwritten.
 */
export const rollback = (queryClient: QueryClient, edited: ReadonlyArray<Edited>): void => {
  for (const { key, before, after } of edited) {
    if (queryClient.getQueryData(key) === after) queryClient.setQueryData(key, before)
    else void queryClient.invalidateQueries({ queryKey: key })
  }
}

/** The nodes of `ids` and everything inside them, from every cached tree. */
const nodesInCache = (queryClient: QueryClient, ids: ReadonlyArray<EntityId>) => {
  const nodes = new Map<string, TreeNode>()
  for (const { tree } of cachedTrees(queryClient)) {
    for (const node of subtreeNodes(tree, ids)) nodes.set(node.id, node)
  }
  return nodes
}

const cancelTrees = (queryClient: QueryClient) => queryClient.cancelQueries({ queryKey: ["docs"] })

const failed = (queryClient: QueryClient, edited: ReadonlyArray<Edited>, error: unknown) => {
  rollback(queryClient, edited)
  toast({
    tone: "error",
    title:
      errorKind(error) === "forbidden"
        ? t`You don't have permission to do that.`
        : errorKind(error) === "conflict"
          ? t`This changed elsewhere. The explorer was refreshed.`
          : t`Something went wrong`,
  })
  void queryClient.invalidateQueries({ queryKey: ["docs"] })
}

interface Optimistic {
  readonly edited: ReadonlyArray<Edited>
}

export interface CreateItemInput {
  readonly kind: ItemKind
  readonly parentId: EntityId
  readonly title: string
  readonly afterId?: EntityId | null | undefined
  /** The signed-in person, shown as its creator until the server answers. */
  readonly by: UserId | null
}

/**
 * Creates a folder or a note (in the folder of the open note: `newItemParent`). It shows at once
 * under a temporary id; the server's node replaces it.
 */
export const createItemMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (input: CreateItemInput): Promise<TreeNode> => {
      const payload = {
        parentId: input.parentId,
        title: input.title,
        ...(input.afterId === undefined ? {} : { afterId: input.afterId }),
      }
      return input.kind === "folder"
        ? callApi((api) => api.folders.create({ payload }))
        : callApi((api) => api.docs.create({ payload }))
    },
    onMutate: async (input: CreateItemInput) => {
      await cancelTrees(queryClient)
      const id = crypto.randomUUID() as EntityId
      const edited = editTrees(queryClient, {
        type: "create",
        kind: input.kind,
        id,
        parentId: input.parentId,
        title: input.title,
        afterId: input.afterId,
        by: input.by,
        at: new Date(),
      })
      return { edited, id }
    },
    onSuccess: (node, _input, context) => {
      editTrees(queryClient, {
        type: "put",
        nodes: [node],
        ...(context === undefined ? {} : { drop: context.id }),
      })
    },
    onError: (error, _input, context) => failed(queryClient, context?.edited ?? [], error),
  })

export interface RenameItemInput {
  readonly kind: ItemKind
  readonly id: EntityId
  readonly title: string
  readonly version?: number | undefined
}

/** Renames a folder or a note. */
export const renameItemMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (input: RenameItemInput): Promise<TreeNode> => {
      const payload = {
        title: input.title,
        ...(input.version === undefined ? {} : { version: input.version }),
      }
      return input.kind === "folder"
        ? callApi((api) =>
            api.folders.rename({ params: { folderId: input.id as FolderId }, payload }),
          )
        : callApi((api) => api.docs.rename({ params: { docId: input.id as DocId }, payload }))
    },
    onMutate: async (input: RenameItemInput): Promise<Optimistic> => {
      await cancelTrees(queryClient)
      return {
        edited: editTrees(queryClient, { type: "rename", id: input.id, title: input.title }),
      }
    },
    onSuccess: (node) => {
      editTrees(queryClient, { type: "put", nodes: [node] })
      void queryClient.invalidateQueries({
        queryKey: isFolderNode(node) ? docKeys.folder(node.id) : docKeys.doc(node.id),
      })
    },
    onError: (error, _input, context) => failed(queryClient, context?.edited ?? [], error),
  })

export interface MoveRequest extends MovePlan {
  /** The versions the caller saw, by id, so a move over a newer change is refused. */
  readonly versions?: ReadonlyMap<string, number> | undefined
  /** Set on the retry once the person accepted who gains or loses access. */
  readonly acceptAccessChange?: boolean | undefined
}

/** What the confirmation of a move that changes who can see it shows, and the move to resend. */
export interface AccessConfirmation {
  /** People who will start seeing what moves. */
  readonly gain: number
  /** People who will stop seeing it. */
  readonly lose: number
  /** Docs and folders that move, everything inside the moved folders included. */
  readonly items: number
  readonly title: string
  readonly description: string
  readonly confirmLabel: string
  /** The same move with the change accepted. */
  readonly retry: MoveRequest
}

/** The `accessChange` a refused move carries, if that is why it was refused. */
export const accessChangeOf = (error: unknown): AccessChange | undefined => {
  if (errorKind(error) !== "conflict") return undefined
  const detail = error instanceof ApiError ? error.detail : error
  if (typeof detail !== "object" || detail === null || !("current" in detail)) return undefined
  const current = detail.current
  if (typeof current !== "object" || current === null || !("accessChange" in current)) return
  const change = current.accessChange
  if (typeof change !== "object" || change === null) return
  const gain = "gain" in change ? change.gain : undefined
  const lose = "lose" in change ? change.lose : undefined
  return typeof gain === "number" && typeof lose === "number" ? { gain, lose } : undefined
}

/** The confirmation for a move refused with `accessChange`, or `undefined` for other refusals. */
export const accessConfirmation = (
  error: unknown,
  request: MoveRequest,
  items: number,
): AccessConfirmation | undefined => {
  const change = accessChangeOf(error)
  if (change === undefined) return undefined
  const gain = plural(change.gain, {
    one: "# person will start seeing it",
    other: "# people will start seeing it",
  })
  const lose = plural(change.lose, {
    one: "# person will stop seeing it",
    other: "# people will stop seeing it",
  })
  return {
    gain: change.gain,
    lose: change.lose,
    items,
    title: plural(items, {
      one: "Move this item and change who can see it?",
      other: "Move # items and change who can see them?",
    }),
    description:
      change.gain === 0 ? `${lose}.` : change.lose === 0 ? `${gain}.` : `${gain}; ${lose}.`,
    confirmLabel: t`Move anyway`,
    retry: { ...request, acceptAccessChange: true },
  }
}

/**
 * Moves one or several docs and folders into one folder, project or the space, in order. A move
 * that changes who can see something is rolled back and handed to `onAccessChange`, for the
 * confirmation that sends `retry`.
 */
export const moveItemsMutation = (
  queryClient: QueryClient,
  onAccessChange: (confirmation: AccessConfirmation) => void,
) =>
  mutationOptions({
    mutationFn: (request: MoveRequest) =>
      callApi((api) =>
        api.docs.moveItems({
          payload: {
            items: request.ids.map((id) => {
              const version = request.versions?.get(id)
              return version === undefined ? { id } : { id, version }
            }),
            parentId: request.parentId,
            ...(request.afterId === undefined ? {} : { afterId: request.afterId }),
            ...(request.acceptAccessChange === true ? { acceptAccessChange: true } : {}),
          },
        }),
      ),
    onMutate: async (request: MoveRequest) => {
      await cancelTrees(queryClient)
      const nodes = nodesInCache(queryClient, request.ids)
      const plan = {
        ids: request.ids,
        parentId: request.parentId,
        afterId: request.afterId,
      }
      return { edited: editTrees(queryClient, { type: "move", plan, nodes }), items: nodes.size }
    },
    onSuccess: (moved) => {
      editTrees(queryClient, {
        type: "put",
        nodes: moved.map((item) => (item.type === "doc" ? item.doc : item.folder)),
      })
      for (const item of moved) {
        void queryClient.invalidateQueries({
          queryKey: item.type === "doc" ? docKeys.doc(item.doc.id) : docKeys.folder(item.folder.id),
        })
      }
    },
    onError: (error, request, context) => {
      const confirmation = accessConfirmation(error, request, context?.items ?? request.ids.length)
      if (confirmation === undefined) {
        failed(queryClient, context?.edited ?? [], error)
        return
      }
      rollback(queryClient, context?.edited ?? [])
      onAccessChange(confirmation)
    },
  })

/** One item to delete, as the explorer shows it. */
export interface DeleteTarget {
  readonly kind: ItemKind
  readonly id: EntityId
  readonly version?: number | undefined
}

/** What a delete took out of the trees, for its undo. */
export interface DeletedItems {
  readonly items: ReadonlyArray<DeleteTarget>
  /** The nodes removed, what was inside the deleted folders included. */
  readonly nodes: ReadonlyArray<TreeNode>
}

const deleteOne = (target: DeleteTarget) => {
  const payload = target.version === undefined ? {} : { version: target.version }
  return target.kind === "folder"
    ? callApi((api) => api.folders.delete({ params: { folderId: target.id as FolderId }, payload }))
    : callApi((api) => api.docs.delete({ params: { docId: target.id as DocId }, payload }))
}

const restoreOne = (target: DeleteTarget) =>
  target.kind === "folder"
    ? callApi((api) => api.folders.restore({ params: { folderId: target.id as FolderId } }))
    : callApi((api) => api.docs.restore({ params: { docId: target.id as DocId } }))

/**
 * Brings deleted items back: they show at once where they were, then come back on the server one
 * by one. A refusal is said and the trees are fetched again.
 */
export const restoreItems = async (
  queryClient: QueryClient,
  deleted: DeletedItems,
): Promise<void> => {
  await cancelTrees(queryClient)
  const edited = editTrees(queryClient, { type: "put", nodes: deleted.nodes })
  try {
    for (const target of deleted.items) {
      const node = await restoreOne(target)
      editTrees(queryClient, { type: "put", nodes: [node] })
    }
  } catch (error) {
    failed(queryClient, edited, error)
  }
}

/**
 * Deletes docs and folders (only the outermost of a selection: see `outermost`), into the trash.
 * They leave the tree at once; the notice that confirms it offers Undo, which restores them.
 */
export const deleteItemsMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async (targets: ReadonlyArray<DeleteTarget>) => {
      for (const target of targets) await deleteOne(target)
    },
    onMutate: async (targets: ReadonlyArray<DeleteTarget>) => {
      await cancelTrees(queryClient)
      const ids = targets.map((target) => target.id)
      const nodes = [...nodesInCache(queryClient, ids).values()]
      const edited = editTrees(queryClient, { type: "delete", ids })
      return { edited, deleted: { items: targets, nodes } satisfies DeletedItems }
    },
    onSuccess: (_result, targets, context) => {
      for (const target of targets) {
        if (target.kind === "doc")
          queryClient.removeQueries({ queryKey: docKeys.doc(target.id as DocId) })
      }
      toast({
        tone: "success",
        title: plural(targets.length, {
          one: "Moved to the trash",
          other: "# items moved to the trash",
        }),
        action: {
          label: t`Undo`,
          onClick: () => {
            if (context !== undefined) void restoreItems(queryClient, context.deleted)
          },
        },
      })
    },
    onError: (error, _targets, context) => failed(queryClient, context?.edited ?? [], error),
  })

/** Copies a folder with what the caller sees inside it, right after it ("Title 1"). */
export const duplicateFolderMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (folderId: FolderId) =>
      callApi((api) => api.folders.duplicate({ params: { folderId } })),
    onSuccess: (duplicated) => {
      editTrees(queryClient, { type: "put", nodes: [duplicated.folder] })
      // What was copied inside is not in the answer.
      if (duplicated.copied > 0) void queryClient.invalidateQueries({ queryKey: ["docs"] })
    },
    onError: (error) => failed(queryClient, [], error),
  })

export interface RestrictInput {
  readonly kind: ItemKind
  readonly id: EntityId
  readonly restricted: boolean
  readonly version?: number | undefined
}

/** Restricts a folder or a note to the people granted it, or opens it to its project again. */
export const restrictItemMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (input: RestrictInput): Promise<TreeNode> => {
      const payload = {
        restricted: input.restricted,
        ...(input.version === undefined ? {} : { version: input.version }),
      }
      return input.kind === "folder"
        ? callApi((api) =>
            api.folders.setRestricted({ params: { folderId: input.id as FolderId }, payload }),
          )
        : callApi((api) =>
            api.docs.setRestricted({ params: { docId: input.id as DocId }, payload }),
          )
    },
    onMutate: async (input: RestrictInput): Promise<Optimistic> => {
      await cancelTrees(queryClient)
      return {
        edited: editTrees(queryClient, {
          type: "restrict",
          id: input.id,
          restricted: input.restricted,
        }),
      }
    },
    onSuccess: (node) => {
      editTrees(queryClient, { type: "put", nodes: [node] })
      void queryClient.invalidateQueries({
        queryKey: isFolderNode(node) ? docKeys.folder(node.id) : docKeys.doc(node.id),
      })
    },
    onError: (error, _input, context) => failed(queryClient, context?.edited ?? [], error),
  })

export type ShareInput =
  | ({ readonly kind: ItemKind; readonly id: EntityId; readonly grant: true } & PrincipalInput)
  | ({ readonly kind: ItemKind; readonly id: EntityId; readonly grant: false } & RevokeAccessInput)

const shareRequest = (input: ShareInput): Promise<void> => {
  const principal = { principalType: input.principalType, principalId: input.principalId }
  if (input.kind === "folder") {
    const params = { folderId: input.id as FolderId }
    return input.grant
      ? callApi((api) => api.folders.grant({ params, payload: { ...principal, role: input.role } }))
      : callApi((api) => api.folders.revoke({ params, payload: principal }))
  }
  const params = { docId: input.id as DocId }
  return input.grant
    ? callApi((api) => api.docs.grant({ params, payload: { ...principal, role: input.role } }))
    : callApi((api) => api.docs.revoke({ params, payload: principal }))
}

/**
 * Shares a folder or a note with a person, a team or a role, or takes that back. Grants flow down
 * to what is inside a folder.
 */
export const shareItemMutation = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: shareRequest,
    onSuccess: (_result, input) => {
      void queryClient.invalidateQueries({
        queryKey:
          input.kind === "folder"
            ? docKeys.folder(input.id as FolderId)
            : docKeys.doc(input.id as DocId),
      })
      void queryClient.invalidateQueries({ queryKey: ["admin", "access", "items", input.id] })
    },
    onError: (error) => failed(queryClient, [], error),
  })
