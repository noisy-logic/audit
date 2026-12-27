import { t } from "@lingui/core/macro"
import type { DocDetail, DocNode } from "@audit/domain/docs/schema"
import type { Me } from "@audit/domain/identity/schema"
import type { DocId } from "@audit/domain/ids"
import { callApi } from "../api.ts"
import { docKeys, docQuery, docTreeQuery } from "../docs/queries.ts"
import { type MoveTarget, moveDown, moveFor, moveUp, subtreeIds } from "../docs/tree.ts"
import { exportVault } from "../docs/vault-export.ts"
import { docHref } from "../entity-links.ts"
import { type ActionContext, absoluteHref, copyText, done, go, runAction } from "./run.ts"
import type { ActionGroup, EntityAction, Loaded, TargetOf } from "./types.ts"

/** What the doc menu reads, loaded once the menu opens. */
export const docActionQueries = (doc: DocNode) => ({
  detail: docQuery(doc.id as DocId),
  tree: docTreeQuery(doc.projectId),
})

export interface DocActionData {
  readonly detail: Loaded<DocDetail>
  readonly tree: Loaded<ReadonlyArray<DocNode>>
  readonly me: Me | undefined
}

/** Moves a doc in the tree and refreshes doc caches. Shared by row menus and drag and drop. */
export const moveDoc = (
  context: ActionContext,
  docId: DocId,
  plan: MoveTarget | undefined,
  message: string,
): void => {
  if (plan === undefined) return
  const { queryClient } = context
  runAction(() => callApi((api) => api.docs.move({ params: { docId }, payload: plan })), {
    invalidate: () => queryClient.invalidateQueries({ queryKey: ["docs"] }),
    after: () => {
      done(message)
      void queryClient.invalidateQueries({ queryKey: docKeys.doc(docId) })
    },
  })
}

/** An item shown only where the caller can perform it. */
const optional = (
  id: string,
  label: string,
  action: (() => void) | undefined,
): ReadonlyArray<EntityAction> => (action === undefined ? [] : [{ id, label, run: action }])

export const docActions = (
  context: ActionContext,
  target: TargetOf<"doc">,
  data: DocActionData,
): ReadonlyArray<ActionGroup> => {
  const { queryClient } = context
  const { doc } = target
  const selfId = doc.id as DocId
  const projectKey = target.projectKey ?? null
  const href = docHref(doc.id, projectKey)
  const docs = data.tree.data ?? []

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: docKeys.space })
    if (doc.projectId !== null) {
      await queryClient.invalidateQueries({ queryKey: docKeys.project(doc.projectId) })
    }
    await queryClient.invalidateQueries({ queryKey: docKeys.doc(selfId) })
  }

  const runMove = (plan: MoveTarget | undefined, message: string) =>
    moveDoc(context, selfId, plan, message)

  const siblings = docs
    .filter((candidate) => candidate.parentId === doc.parentId)
    .toSorted((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0))
  const index = siblings.findIndex((candidate) => candidate.id === doc.id)
  const priorSibling = index > 0 ? siblings[index - 1] : undefined
  const parent = docs.find((candidate) => candidate.id === doc.parentId)

  const structure: ReadonlyArray<EntityAction> = [
    {
      id: "move-up",
      label: t`Move up`,
      icon: "arrow-up",
      disabled: moveUp(docs, selfId) === undefined,
      run: () => runMove(moveUp(docs, selfId), t`Moved up.`),
    },
    {
      id: "move-down",
      label: t`Move down`,
      icon: "arrow-down",
      disabled: moveDown(docs, selfId) === undefined,
      run: () => runMove(moveDown(docs, selfId), t`Moved down.`),
    },
    {
      id: "nest",
      label: t`Nest under previous`,
      icon: "corner-down-right",
      disabled: priorSibling === undefined,
      run: () =>
        runMove(
          priorSibling === undefined
            ? undefined
            : moveFor(docs, selfId, priorSibling.id as DocId, "inside"),
          t`Nested.`,
        ),
    },
    {
      id: "move-out",
      label: t`Move out`,
      icon: "corner-up-left",
      disabled: parent === undefined,
      run: () =>
        runMove(
          parent === undefined
            ? undefined
            : { parentId: parent.parentId, afterId: parent.id as DocId },
          t`Moved out.`,
        ),
    },
  ]

  const descendantCount = data.tree.data === undefined ? 0 : subtreeIds(docs, selfId).size - 1
  const role = data.detail.data?.myRole
  const canDelete = role === "manager" || (role === "editor" && data.me?.userId === doc.createdBy)

  const deleteDoc = () => {
    const deletedIds = subtreeIds(docs, selfId)
    const openIsDeleted = [...deletedIds].some((id) => window.location.pathname.includes(id))
    const parentHref =
      parent !== undefined
        ? docHref(parent.id, projectKey)
        : projectKey === null
          ? "/docs"
          : `/p/${projectKey}/docs`
    // Leave the deleted doc and confirm inside the request itself: the cache refresh (and the
    // realtime event) refetch the deleted doc, and its 404 can remove the view holding this menu.
    runAction(
      async () => {
        await callApi((api) => api.docs.delete({ params: { docId: selfId }, payload: {} }))
        done(t`Doc deleted`)
        if (openIsDeleted) go(context, parentHref)
      },
      { invalidate },
    )
  }

  const title = doc.title || t`Untitled`
  const deleteTitle =
    descendantCount === 0
      ? t`Delete “${title}”?`
      : descendantCount === 1
        ? t`Delete “${title}” and its 1 sub-doc?`
        : t`Delete “${title}” and its ${descendantCount} sub-docs?`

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
      ...optional("new-sub-doc", t`New sub-doc`, target.onNewSubDoc),
      ...optional("import-vault", t`Import vault here…`, target.onImportVault),
    ],
    [
      { id: "structure", label: t`Move`, children: structure, pending: data.tree.pending },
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
          title: deleteTitle,
          description: t`The doc will be removed from the tree.`,
          confirmLabel: t`Delete`,
        },
        run: deleteDoc,
      },
    ],
  ]
}
