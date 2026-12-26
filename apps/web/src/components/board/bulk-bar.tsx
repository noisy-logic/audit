import { Plural, useLingui } from "@lingui/react/macro"
import { plural } from "@lingui/core/macro"
import { useEffect, useState, type ReactNode } from "react"
import { ArrowRightLeft, Tag, Trash2, UserPlus, X } from "lucide-react"
import type { BoardId, ColumnId, LabelId, TaskId, UserId } from "@audit/domain/ids"
import type { Label } from "@audit/domain/projects/schema"
import type { Member } from "@audit/domain/identity/schema"
import { Button } from "@audit/ui/button.tsx"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { Menu, MenuContent, MenuGroup, MenuItem, MenuLabel, MenuTrigger } from "@audit/ui/menu.tsx"
import { announce } from "@audit/web-core/announce"
import { useBulkAction } from "./board-mutations.ts"
import type { BulkAction } from "@audit/web-core/board/mutations"

export interface BulkBarProps {
  /** The board the tasks sit on; `null` when they may come from several (My tasks). */
  readonly boardId: BoardId | null
  readonly taskIds: ReadonlyArray<TaskId>
  /** Columns to move to; empty hides "Move to". */
  readonly columns: ReadonlyArray<{ readonly id: string; readonly name: string }>
  /** Labels to add; empty hides "Add label". */
  readonly labels: ReadonlyArray<Label>
  readonly members: ReadonlyArray<Member>
  readonly onDone: () => void
}

/**
 * Actions on the selected tasks, floating above the page's bottom edge (and the phone tab bar):
 * move, assign, label and delete, each a menu or a confirmed button.
 */
export function BulkBar({ boardId, taskIds, columns, labels, members, onDone }: BulkBarProps) {
  const { t } = useLingui()
  const bulk = useBulkAction(boardId)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const count = taskIds.length
  // Selecting happens on a checkbox or the x key, away from this bar: say the new count.
  useEffect(() => {
    announce(plural(count, { one: "# selected", other: "# selected" }))
  }, [count])

  // Not `mutate`'s onSuccess: the refetch after a delete removes the selected cards, which
  // unmounts this bar first, and React Query drops callbacks of unmounted observers. The
  // promise settles regardless; the hook's onError already reports failures.
  const run = (action: BulkAction) => {
    bulk.mutateAsync(action).then(onDone, () => {})
  }

  return (
    <section
      aria-label={t`Bulk actions`}
      className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-40 mx-auto flex w-fit max-w-[calc(100vw-1rem)] flex-wrap items-center gap-1 rounded-lg bg-surface p-1.5 text-base shadow-lg ring-1 ring-line md:bottom-4"
    >
      <span className="px-2 font-medium tabular-nums">
        <Plural value={taskIds.length} one="# selected" other="# selected" />
      </span>
      {columns.length > 0 && (
        <BulkMenu
          icon={<ArrowRightLeft aria-hidden="true" />}
          label={t`Move to`}
          triggerLabel={t`Move selected to column`}
          disabled={bulk.isPending}
          options={columns.map((column) => ({ value: column.id, label: column.name }))}
          onPick={(columnId) => run({ _tag: "move", taskIds, columnId: columnId as ColumnId })}
        />
      )}
      <BulkMenu
        icon={<UserPlus aria-hidden="true" />}
        label={t`Assign`}
        triggerLabel={t`Assign selected to`}
        disabled={bulk.isPending}
        options={members.map((member) => ({ value: member.userId, label: member.displayName }))}
        onPick={(userId) => run({ _tag: "assign", taskIds, add: [userId as UserId] })}
      />
      {labels.length > 0 && (
        <BulkMenu
          icon={<Tag aria-hidden="true" />}
          label={t`Label`}
          triggerLabel={t`Add label to selected`}
          disabled={bulk.isPending}
          options={labels.map((label) => ({ value: label.id, label: label.name }))}
          onPick={(labelId) => run({ _tag: "label", taskIds, add: [labelId as LabelId] })}
        />
      )}
      <Button
        variant="ghost"
        size="sm"
        className="text-danger"
        aria-label={t`Delete`}
        onClick={() => setConfirmOpen(true)}
      >
        <Trash2 aria-hidden="true" />
        <span className="max-sm:sr-only">{t`Delete`}</span>
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label={t`Clear selection`} onClick={onDone}>
        <X aria-hidden="true" />
      </Button>
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent size="sm">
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
              variant="destructive-solid"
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

function BulkMenu({
  icon,
  label,
  triggerLabel,
  disabled,
  options,
  onPick,
}: {
  readonly icon: ReactNode
  readonly label: string
  readonly triggerLabel: string
  readonly disabled: boolean
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly onPick: (value: string) => void
}) {
  return (
    <Menu>
      <MenuTrigger
        disabled={disabled}
        render={<Button variant="ghost" size="sm" aria-label={triggerLabel} />}
      >
        {icon}
        <span className="max-sm:sr-only">{label}</span>
      </MenuTrigger>
      <MenuContent side="top" className="max-h-72">
        <MenuGroup>
          <MenuLabel>{triggerLabel}</MenuLabel>
          {options.map((option) => (
            <MenuItem key={option.value} onClick={() => onPick(option.value)}>
              <span className="truncate">{option.label}</span>
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuContent>
    </Menu>
  )
}
