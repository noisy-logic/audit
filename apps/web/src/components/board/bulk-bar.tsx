import { Plural, useLingui } from "@lingui/react/macro"
import { useState } from "react"
import type { BoardId, ColumnId, LabelId, TaskId, UserId } from "@audit/domain/ids"
import type { Label } from "@audit/domain/projects/schema"
import type { Member } from "@audit/domain/identity/schema"
import type { BoardView } from "@audit/domain/tasks/schema"
import { Button } from "@audit/ui/button.tsx"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { Select } from "@audit/ui/select.tsx"
import { useBulkAction, type BulkAction } from "./board-mutations.ts"

export interface BulkBarProps {
  readonly boardId: BoardId
  readonly taskIds: ReadonlyArray<TaskId>
  readonly columns: BoardView["columns"]
  readonly labels: ReadonlyArray<Label>
  readonly members: ReadonlyArray<Member>
  readonly onDone: () => void
}

export function BulkBar({ boardId, taskIds, columns, labels, members, onDone }: BulkBarProps) {
  const { t } = useLingui()
  const bulk = useBulkAction(boardId)
  const [confirmOpen, setConfirmOpen] = useState(false)

  // Not `mutate`'s onSuccess: the refetch after a delete removes the selected cards, which
  // unmounts this bar first, and React Query drops callbacks of unmounted observers. The
  // promise settles regardless; the hook's onError already reports failures.
  const run = (action: BulkAction) => {
    bulk.mutateAsync(action).then(onDone, () => {})
  }

  return (
    <section
      aria-label={t`Bulk actions`}
      className="bg-surface fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-40 mx-auto flex w-fit max-w-[calc(100vw-2rem)] flex-wrap items-center gap-2 rounded-lg border p-2 text-sm shadow-lg md:bottom-4"
    >
      <span className="font-medium">
        <Plural value={taskIds.length} one="# task selected" other="# tasks selected" />
      </span>
      <Select
        value={null}
        onValueChange={(columnId) => run({ _tag: "move", taskIds, columnId: columnId as ColumnId })}
        aria-label={t`Move selected to column`}
        className="min-w-36 max-w-full"
        placeholder={t`Move to column`}
        options={columns.map((column) => ({ value: column.id, label: column.name }))}
      />
      <Select
        value={null}
        onValueChange={(userId) => run({ _tag: "assign", taskIds, add: [userId as UserId] })}
        aria-label={t`Assign selected to`}
        className="min-w-36 max-w-full"
        placeholder={t`Assign to`}
        options={members.map((member) => ({ value: member.userId, label: member.displayName }))}
      />
      <Select
        value={null}
        onValueChange={(labelId) => run({ _tag: "label", taskIds, add: [labelId as LabelId] })}
        aria-label={t`Add label to selected`}
        className="min-w-36 max-w-full"
        placeholder={t`Add label`}
        options={labels.map((label) => ({ value: label.id, label: label.name }))}
      />
      <Button variant="destructive" size="sm" onClick={() => setConfirmOpen(true)}>
        {t`Delete`}
      </Button>
      <Button variant="ghost" size="sm" onClick={onDone} className="ms-auto">
        {t`Clear selection`}
      </Button>
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t`Delete selected tasks?`}</DialogTitle>
            <DialogDescription>
              <Plural
                value={taskIds.length}
                one="This deletes # task. This cannot be undone."
                other="This deletes # tasks. This cannot be undone."
              />
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              {t`Cancel`}
            </Button>
            <Button
              variant="destructive"
              disabled={bulk.isPending}
              onClick={() => {
                setConfirmOpen(false)
                run({ _tag: "delete", taskIds })
              }}
            >
              {t`Delete`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
