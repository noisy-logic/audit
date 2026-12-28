import type { LabelId, TaskId, UserId } from "@audit/domain/ids"
import type { Label } from "@audit/domain/projects/schema"
import { Button, IconButton } from "@audit/kit/button"
import { Menu } from "@audit/kit/menu"
import { announce } from "@audit/web-core/announce"
import { modKey } from "@audit/web-core/platform"
import { plural, t } from "@lingui/core/macro"
import Trash2 from "lucide-solid/icons/trash"
import X from "lucide-solid/icons/x"
import { Show } from "solid-js"
import type { BoardData } from "./board-data.ts"
import type { BoardSelection } from "./board-selection.ts"

/**
 * What can be done to the selected cards at once: move, assign, label (one project's), delete
 * (with Undo). The board moves them to a column, My tasks to a column category.
 */
export const BulkBar = (props: {
  data: Pick<BoardData, "members" | "memberNames" | "taskName" | "tasks" | "bulk">
  selection: Pick<BoardSelection, "selected" | "clear">
  /** Where "Move to" offers to move them. */
  targets: ReadonlyArray<{ readonly id: string; readonly name: string }>
  onMove: (target: string) => void
  /** Deletes them with Undo, the first one named in the notice. */
  onDelete: (ids: ReadonlyArray<TaskId>, label: string) => void
  editable: boolean
  /** The project's labels "Label" adds; none on My tasks, whose tasks come from many projects. */
  labels?: ReadonlyArray<Label>
}) => {
  const count = () => props.selection.selected().size
  const label = (target: Label) => {
    const ids = [...props.selection.selected()] as Array<TaskId>
    const taskName = props.data.taskName
    props.data.bulk({ _tag: "label", taskIds: ids, add: [target.id as LabelId] }).then(
      () =>
        announce(
          ids.length === 1
            ? t`Labelled ${taskName(ids[0] ?? "")} ${target.name}.`
            : t`Labelled ${ids.length} tasks ${target.name}.`,
        ),
      () => undefined,
    )
  }
  const assign = (userId: string) => {
    const ids = [...props.selection.selected()] as Array<TaskId>
    const name = props.data.memberNames().get(userId) ?? ""
    const taskName = props.data.taskName
    props.data.bulk({ _tag: "assign", taskIds: ids, add: [userId as UserId] }).then(
      () =>
        announce(
          ids.length === 1
            ? t`Assigned ${taskName(ids[0] ?? "")} to ${name}.`
            : t`Assigned ${ids.length} tasks to ${name}.`,
        ),
      // The mutation's toast says it failed.
      () => undefined,
    )
  }
  const deletable = () =>
    [...props.selection.selected()].every((id) => props.data.tasks().get(id)?.canDelete === true)
  const remove = () => {
    const ids = [...props.selection.selected()] as Array<TaskId>
    props.onDelete(ids, props.data.taskName(ids[0] ?? ""))
    props.selection.clear()
  }
  // A toolbar's keys: the arrows move between its buttons (the far end wraps), Home and End go
  // to its ends.
  const moveFocus = (bar: HTMLElement, event: KeyboardEvent) => {
    const buttons = [...bar.querySelectorAll<HTMLButtonElement>("button")]
    const at = buttons.indexOf(event.target as HTMLButtonElement)
    if (at < 0) return
    const forward = getComputedStyle(bar).direction === "rtl" ? -1 : 1
    const next =
      event.key === "ArrowRight"
        ? at + forward
        : event.key === "ArrowLeft"
          ? at - forward
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : undefined
    if (next === undefined) return
    event.preventDefault()
    buttons[(next + buttons.length) % buttons.length]?.focus()
  }
  return (
    <Show when={count() > 0}>
      <div
        role="toolbar"
        aria-label={t`Selected tasks`}
        ref={(bar) => bar.addEventListener("keydown", (event) => moveFocus(bar, event))}
        class="fixed inset-x-4 bottom-20 z-40 mx-auto flex max-w-max items-center gap-1 rounded-xl bg-surface p-1.5 ps-3.5 shadow-lg ring-1 ring-line toast-motion forced-colors:bg-[Canvas] forced-colors:outline-1 forced-colors:outline-solid md:bottom-6"
      >
        <span class="flex flex-col pe-2">
          <span class="text-base font-medium whitespace-nowrap text-fg-strong tabular-nums">
            {plural(count(), { one: "# selected", other: "# selected" })}
          </span>
          {/* How to add more: the board shows no boxes until a selection starts. */}
          <span class="text-xs text-fg-subtle max-md:hidden">
            {t`${modKey()}+click or X adds a card, Shift+click a run`}
          </span>
        </span>
        <Show when={props.editable}>
          <Menu
            placement="top-start"
            entries={props.targets.map((target) => ({
              label: target.name,
              onSelect: () => props.onMove(target.id),
            }))}
            trigger={(trigger) => (
              <Button {...trigger} size="sm" variant="ghost">
                {t`Move to`}
              </Button>
            )}
          />
          <Menu
            placement="top-start"
            entries={(props.data.members.data ?? []).map((member) => ({
              label: member.displayName,
              onSelect: () => assign(member.userId),
            }))}
            trigger={(trigger) => (
              <Button {...trigger} size="sm" variant="ghost">
                {t`Assign`}
              </Button>
            )}
          />
          <Show when={(props.labels?.length ?? 0) > 0}>
            <Menu
              placement="top-start"
              entries={(props.labels ?? []).map((target) => ({
                label: target.name,
                onSelect: () => label(target),
              }))}
              trigger={(trigger) => (
                <Button {...trigger} size="sm" variant="ghost">
                  {t`Label`}
                </Button>
              )}
            />
          </Show>
          {/* Only when the server lets this person delete every selected task. */}
          <Show when={deletable()}>
            <Button size="sm" variant="ghost" icon={Trash2} class="text-danger" onClick={remove}>
              {t`Delete`}
            </Button>
          </Show>
        </Show>
        <IconButton
          label={t`Clear the selection`}
          icon={X}
          size="sm"
          onClick={() => props.selection.clear()}
        />
      </div>
    </Show>
  )
}
