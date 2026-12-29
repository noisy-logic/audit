import { t } from "@lingui/core/macro"
import type { DocDetail, DocNode, DocTree } from "@audit/domain/docs/schema"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { Me } from "@audit/domain/identity/schema"
import type { DocId, EntityId, ProjectId } from "@audit/domain/ids"
import { docQuery, docTreeQuery } from "../docs/queries.ts"
import {
  type AccessConfirmation,
  deleteItemsMutation,
  moveItemsMutation,
  type MoveRequest,
} from "../docs/explorer-mutations.ts"
import { altMove } from "../docs/explorer-keys.ts"
import { explorerTree, type ExplorerTree } from "../docs/tree.ts"
import { exportVault } from "../docs/vault-export.ts"
import { docHref, folderHref } from "../entity-links.ts"
import { toast } from "../toast.ts"
import { type ActionContext, absoluteHref, copyText, go, mutate } from "./run.ts"
import type { ActionGroup, EntityAction, Loaded, TargetOf } from "./types.ts"

/** What the doc menu reads, loaded once the menu opens. */
export const docActionQueries = (doc: DocNode) => ({
  detail: docQuery(doc.id),
  tree: docTreeQuery(doc.projectId),
})

export interface DocActionData {
  readonly detail: Loaded<DocDetail>
  readonly tree: Loaded<DocTree>
  readonly me: Me | undefined
}

/** The project of a tree, or the space's id: the parent of its top level. */
export const treeScope = (projectId: ProjectId | null): EntityId => projectId ?? WORKSPACE_SPACE_ID

/**
 * A move confirmation as a notice, for menus that have no dialog of their own: its button sends
 * the move again with the change accepted.
 */
export const confirmInNotice =
  (context: ActionContext) =>
  (confirmation: AccessConfirmation): void =>
    toast({
      title: confirmation.title,
      description: confirmation.description,
      duration: Number.POSITIVE_INFINITY,
      action: {
        label: confirmation.confirmLabel,
        onClick: () => moveItems(context, confirmation.retry, confirmInNotice(context)),
      },
    })

/**
 * Moves docs and folders with the explorer's optimistic update. A move that changes who can see
 * something goes to `onAccessChange` (the view's confirmation dialog), else to a notice.
 */
export const moveItems = (
  context: ActionContext,
  request: MoveRequest,
  onAccessChange: (confirmation: AccessConfirmation) => void = confirmInNotice(context),
): void => {
  mutate(context.queryClient, moveItemsMutation(context.queryClient, onAccessChange), request)
}

/** Move up, down, out of its folder and into the folder above, as Alt and an arrow do. */
export const structureActions = (
  context: ActionContext,
  tree: ExplorerTree | undefined,
  scope: EntityId,
  id: string,
  onAccessChange: ((confirmation: AccessConfirmation) => void) | undefined,
): ReadonlyArray<EntityAction> => {
  const plan = (key: string) =>
    tree === undefined ? undefined : altMove({ tree, order: "manual", scope }, [id], key)
  const item = (
    actionId: string,
    label: string,
    key: string,
    icon: EntityAction["icon"],
  ): EntityAction => {
    const move = plan(key)
    return {
      id: actionId,
      label,
      icon,
      disabled: move === undefined,
      run: () => {
        if (move !== undefined) moveItems(context, move, onAccessChange)
      },
    }
  }
  return [
    item("move-up", t`Move up`, "ArrowUp", "arrow-up"),
    item("move-down", t`Move down`, "ArrowDown", "arrow-down"),
    item("move-into", t`Move into the folder above`, "ArrowRight", "corner-down-right"),
    item("move-out", t`Move out of the folder`, "ArrowLeft", "corner-up-left"),
  ]
}

/** An item shown only where the caller can perform it. */
export const optional = (
  id: string,
  label: string,
  action: (() => void) | undefined,
): ReadonlyArray<EntityAction> => (action === undefined ? [] : [{ id, label, run: action }])

/** Where the explorer goes once the open item is deleted: its folder, or the docs page. */
export const leaveHref = (
  parentId: EntityId,
  tree: ExplorerTree | undefined,
  projectSlug: string | null,
) =>
  tree?.items.get(parentId)?.kind === "folder"
    ? folderHref(parentId, projectSlug)
    : projectSlug === null
      ? "/docs"
      : `/p/${projectSlug}/docs`

export const docActions = (
  context: ActionContext,
  target: TargetOf<"doc">,
  data: DocActionData,
): ReadonlyArray<ActionGroup> => {
  const { queryClient } = context
  const { doc } = target
  const selfId = doc.id as DocId
  const projectSlug = target.projectSlug ?? null
  const href = docHref(doc.id, projectSlug)
  const tree = data.tree.data === undefined ? undefined : explorerTree(data.tree.data)

  const role = data.detail.data?.myRole
  const canDelete = role === "manager" || (role === "editor" && data.me?.userId === doc.createdBy)

  const deleteDoc = () => {
    const openIsDeleted = window.location.pathname.includes(selfId)
    mutate(queryClient, deleteItemsMutation(queryClient), [
      { kind: "doc", id: selfId, version: doc.version },
    ])
    if (openIsDeleted) go(context, leaveHref(doc.parentId, tree, projectSlug))
  }

  const title = doc.title || t`Untitled`

  const exportItems: ReadonlyArray<EntityAction> = [
    {
      id: "export-md",
      label: t`Markdown`,
      run: () => window.location.assign(`/api/docs/${doc.id}/export/md`),
    },
    {
      id: "export-html",
      label: t`HTML`,
      run: () => window.location.assign(`/api/docs/${doc.id}/export/html`),
    },
    {
      id: "export-vault-portable",
      label: t`Obsidian vault (.zip)`,
      run: () => exportVault(doc.id, "portable"),
    },
    {
      id: "export-vault-lossless",
      label: t`Lossless vault for re-import (.zip)`,
      run: () => exportVault(doc.id, "lossless"),
    },
  ]

  const tabItems: ReadonlyArray<EntityAction> = [
    ...optional("close-tab", t`Close`, target.onCloseTab),
    ...optional("close-others", t`Close others`, target.onCloseOthers),
    ...optional("pin", target.pinned === true ? t`Unpin` : t`Pin`, target.onTogglePin),
  ]

  return [
    ...(tabItems.length === 0 ? [] : [tabItems]),
    [
      { id: "open", label: t`Open`, run: () => go(context, href) },
      {
        id: "open-side",
        label: t`Open to the side`,
        shortcut: "⇧↵",
        disabled: target.onOpenSide === undefined,
        run: target.onOpenSide,
      },
      {
        id: "open-tab",
        label: t`Open in new tab`,
        disabled: target.onOpenTab === undefined,
        run: target.onOpenTab,
      },
      ...optional("open-below", t`Split down`, target.onOpenBelow),
      ...optional(
        "bookmark",
        target.bookmarked === true ? t`Remove bookmark` : t`Bookmark`,
        target.onToggleBookmark,
      ),
      ...optional("reveal", t`Reveal in file tree`, target.onReveal),
      ...(target.onRename === undefined
        ? []
        : [{ id: "rename", label: t`Rename`, shortcut: "F2", run: target.onRename }]),
    ],
    [
      ...optional("move-to", t`Move to…`, target.onMoveTo),
      {
        id: "structure",
        label: t`Move`,
        children: structureActions(
          context,
          tree,
          treeScope(doc.projectId),
          doc.id,
          target.onAccessChange,
        ),
        pending: data.tree.pending,
      },
      { id: "export", label: t`Export`, children: exportItems },
      { id: "settings", label: t`Properties`, run: target.onOpenProperties },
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
          : t`Only the creator or a manager can delete this doc`,
        confirm: {
          title: t`Delete “${title}”?`,
          description: t`The doc moves to the trash. Undo brings it back.`,
          confirmLabel: t`Delete`,
        },
        run: deleteDoc,
      },
    ],
  ]
}
