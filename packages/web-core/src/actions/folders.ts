/**
 * A folder's actions, as Obsidian's folder menu: new note and new folder inside it, rename,
 * duplicate, move, who can see it, vault import and export, copy link, delete with undo.
 */
import { plural, t } from "@lingui/core/macro"
import type { DocTree, FolderDetail, FolderNode } from "@audit/domain/docs/schema"
import type { Me } from "@audit/domain/identity/schema"
import { deleteItemsMutation, duplicateFolderMutation } from "../docs/explorer-mutations.ts"
import { folderQuery, docTreeQuery } from "../docs/queries.ts"
import { descendants, explorerTree } from "../docs/tree.ts"
import { exportVault } from "../docs/vault-export.ts"
import { folderHref } from "../entity-links.ts"
import { leaveHref, optional, structureActions, treeScope } from "./docs.ts"
import { type ActionContext, absoluteHref, copyText, go, mutate } from "./run.ts"
import type { ActionGroup, EntityAction, Loaded, TargetOf } from "./types.ts"

/** What the folder menu reads, loaded once the menu opens. */
export const folderActionQueries = (folder: FolderNode) => ({
  detail: folderQuery(folder.id),
  tree: docTreeQuery(folder.projectId),
})

export interface FolderActionData {
  readonly detail: Loaded<FolderDetail>
  readonly tree: Loaded<DocTree>
  readonly me: Me | undefined
}

export const folderActions = (
  context: ActionContext,
  target: TargetOf<"folder">,
  data: FolderActionData,
): ReadonlyArray<ActionGroup> => {
  const { queryClient } = context
  const { folder } = target
  const projectSlug = target.projectSlug ?? null
  const href = folderHref(folder.id, projectSlug)
  const tree = data.tree.data === undefined ? undefined : explorerTree(data.tree.data)
  const inside = tree === undefined ? 0 : descendants(tree, folder.id).length
  const role = data.detail.data?.myRole
  const canDelete =
    role === "manager" || (role === "editor" && data.me?.userId === folder.createdBy)
  const canWrite = role === "manager" || role === "editor"
  const title = folder.title

  const deleteFolder = () => {
    const open = window.location.search.includes(folder.id)
    mutate(queryClient, deleteItemsMutation(queryClient), [
      { kind: "folder", id: folder.id, version: folder.version },
    ])
    if (open) go(context, leaveHref(folder.parentId, tree, projectSlug))
  }

  const exportItems: ReadonlyArray<EntityAction> = [
    {
      id: "export-vault-portable",
      label: t`Obsidian vault (.zip)`,
      run: () => exportVault(folder.id, "portable"),
    },
    {
      id: "export-vault-lossless",
      label: t`Lossless vault for re-import (.zip)`,
      run: () => exportVault(folder.id, "lossless"),
    },
  ]

  return [
    [
      ...(target.onNewNote === undefined
        ? []
        : [
            {
              id: "new-note",
              label: t`New note`,
              icon: "file-plus" as const,
              run: target.onNewNote,
            },
          ]),
      ...(target.onNewFolder === undefined
        ? []
        : [
            {
              id: "new-folder",
              label: t`New folder`,
              icon: "folder-plus" as const,
              run: target.onNewFolder,
            },
          ]),
      ...optional("reveal", t`Reveal in file tree`, target.onReveal),
      ...(target.onRename === undefined
        ? []
        : [{ id: "rename", label: t`Rename`, shortcut: "F2", run: target.onRename }]),
      {
        id: "duplicate",
        label: t`Make a copy`,
        icon: "copy",
        pending: data.detail.pending,
        disabled: !canWrite,
        run: () => mutate(queryClient, duplicateFolderMutation(queryClient), folder.id),
      },
    ],
    [
      ...(target.onMoveTo === undefined
        ? []
        : [
            {
              id: "move-to",
              label: t`Move to…`,
              icon: "folder-input" as const,
              run: target.onMoveTo,
            },
          ]),
      {
        id: "structure",
        label: t`Move`,
        children: structureActions(
          context,
          tree,
          treeScope(folder.projectId),
          folder.id,
          target.onAccessChange,
        ),
        pending: data.tree.pending,
      },
      ...(target.onShare === undefined
        ? []
        : [
            { id: "share", label: t`Who can see it`, icon: "shield" as const, run: target.onShare },
          ]),
      ...optional("import-vault", t`Import vault here…`, target.onImportVault),
      { id: "export", label: t`Export`, children: exportItems },
    ],
    [
      {
        id: "copy-link",
        label: t`Copy link`,
        icon: "copy",
        run: () => copyText(absoluteHref(href), t`Link copied`),
      },
    ],
    [
      {
        id: "delete",
        label: t`Delete`,
        icon: "trash-2",
        variant: "destructive",
        pending: data.detail.pending,
        disabled: !canDelete,
        disabledReason: canDelete
          ? undefined
          : t`Only the creator or a manager can delete this folder`,
        confirm: {
          title:
            inside === 0
              ? t`Delete “${title}”?`
              : plural(inside, {
                  one: `Delete “${title}” and the item inside it?`,
                  other: `Delete “${title}” and the # items inside it?`,
                }),
          description: t`It moves to the trash with what is inside it. Undo brings it all back.`,
          confirmLabel: t`Delete`,
        },
        run: deleteFolder,
      },
    ],
  ]
}
