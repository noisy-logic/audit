/**
 * The workspace's writes to the tree: renames, moves (asking first when a move changes who can see
 * the items) and deletes (asking first, then closing the tabs of what went). The two confirmations
 * are `dialogs`, drawn once by the workspace.
 */
import type { DocId } from "@audit/domain/ids"
import { ConfirmDialog } from "@audit/kit/dialog"
import {
  deleteItemsMutation,
  moveItemsMutation,
  renameItemMutation,
  type AccessConfirmation,
  type DeleteTarget,
} from "@audit/web-core/docs/explorer-mutations"
import { closeTabRemembered, docTabsNow, setSplitTab } from "@audit/web-core/docs/tabs"
import { plural, t } from "@lingui/core/macro"
import { useMutation, useQueryClient } from "@tanstack/solid-query"
import { createSignal, type JSX } from "solid-js"
import type { DocsScope } from "./scope.ts"
import { address } from "./workspace-navigation.ts"

/** Something to delete once the person confirms. */
export interface PendingDelete {
  readonly targets: ReadonlyArray<DeleteTarget & { readonly title: string }>
  readonly done?: () => void
}

export const useDocWrites = (options: {
  readonly scope: DocsScope
  readonly docId: () => DocId | undefined
  readonly split: () => DocId | undefined
  readonly go: (href: string, replace?: boolean) => void
}) => {
  const queryClient = useQueryClient()
  const rename = useMutation(() => renameItemMutation(queryClient))
  const [accessChange, setAccessChange] = createSignal<AccessConfirmation>()
  const move = useMutation(() =>
    moveItemsMutation(queryClient, (confirmation) => setAccessChange(confirmation)),
  )
  const remove = useMutation(() => deleteItemsMutation(queryClient))
  const [pendingDelete, setPendingDelete] = createSignal<PendingDelete>()

  const confirmDelete = async () => {
    const pending = pendingDelete()
    if (pending === undefined) return
    await remove.mutateAsync(pending.targets)
    const gone = new Set<string>(pending.targets.map((target) => target.id))
    const main = options.docId()
    for (const target of pending.targets) {
      if (docTabsNow().tabs.some((tab) => tab.id === target.id))
        closeTabRemembered(target.id as DocId)
    }
    const side = options.split()
    if (side !== undefined && gone.has(side)) setSplitTab(null)
    if (main !== undefined && gone.has(main)) options.go(options.scope.home, true)
    else if (side !== undefined && gone.has(side))
      options.go(address(main!, options.scope.projectSlug, {}), true)
    pending.done?.()
  }

  const dialogs: JSX.Element = (
    <>
      <ConfirmDialog
        open={pendingDelete() !== undefined}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(undefined)
        }}
        title={
          (pendingDelete()?.targets.length ?? 0) > 1
            ? plural(pendingDelete()?.targets.length ?? 0, {
                one: "Delete # item?",
                other: "Delete # items?",
              })
            : t`Delete “${pendingDelete()?.targets[0]?.title ?? ""}”?`
        }
        description={t`It moves to the trash. You can undo right after.`}
        confirmLabel={t`Delete`}
        danger
        onConfirm={confirmDelete}
      />
      <ConfirmDialog
        open={accessChange() !== undefined}
        onOpenChange={(open) => {
          if (!open) setAccessChange(undefined)
        }}
        title={accessChange()?.title ?? ""}
        description={accessChange()?.description ?? ""}
        confirmLabel={accessChange()?.confirmLabel ?? t`Move anyway`}
        onConfirm={() => {
          const retry = accessChange()?.retry
          if (retry !== undefined) move.mutate(retry)
        }}
      />
    </>
  )

  return { rename: rename.mutate, move: move.mutate, askDelete: setPendingDelete, dialogs }
}
