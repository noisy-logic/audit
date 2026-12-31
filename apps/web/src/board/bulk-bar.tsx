import type { LabelId, TaskId, UserId } from "@audit/domain/ids"
import type { Label } from "@audit/domain/projects/schema"
import { Button, IconButton } from "@audit/kit/button"
import { Menu } from "@audit/kit/menu"
import { Popover } from "@audit/kit/popover"
import { announce } from "@audit/web-core/announce"
import { modKey } from "@audit/web-core/platform"
import { plural, t } from "@lingui/core/macro"
import ArrowRightLeft from "lucide-solid/icons/arrow-right-left"
import Tag from "lucide-solid/icons/tag"
import Trash2 from "lucide-solid/icons/trash"
import UserPlus from "lucide-solid/icons/user-plus"
import X from "lucide-solid/icons/x"
import { Show } from "solid-js"
import { PeoplePicker } from "../tasks/people-picker.tsx"
import type { BoardData } from "./board-data.ts"
import type { BoardSelection } from "./board-selection.ts"

/**
 * What can be done to the selected cards at once: move, assign, label or unlabel (one project's),
 * delete (with Undo). The board moves them to a column, My tasks to a column category. It takes a
 * row of its own at the end of the page, centred on it: nothing it covers is out of reach.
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
  /** What the page shows a task as, for the hint on adding more: the list's rows, else cards. */
  unit?: "row"
}) => {
  const count = () => props.selection.selected().size
  /** Whether every selected task has the label: then its entry is checked, and takes it off. */
  const onAll = (target: Label) =>
    [...props.selection.selected()].every((id) =>
      props.data.tasks().get(id)?.labels.includes(target.id),
    )
  const label = (target: Label, on: boolean) => {
    const ids = [...props.selection.selected()] as Array<TaskId>
    const taskName = props.data.taskName
    const change = [target.id as LabelId]
    props.data
      .bulk({ _tag: "label", taskIds: ids, add: on ? change : [], remove: on ? [] : change })
      .then(
        () =>
          announce(
            on
              ? ids.length === 1
                ? t`Labelled ${taskName(ids[0] ?? "")} ${target.name}.`
                : t`Labelled ${ids.length} tasks ${target.name}.`
              : ids.length === 1
                ? t`Took ${target.name} off ${taskName(ids[0] ?? "")}.`
                : t`Took ${target.name} off ${ids.length} tasks.`,
          ),
        () => undefined,
      )
  }
  /** Whether a person is on every selected task, on some of them, or on none. */
  const assigned = (userId: string): boolean | "mixed" => {
    const ids = [...props.selection.selected()]
    const on = ids.filter((id) =>
      props.data
        .tasks()
        .get(id)
        ?.assignees.includes(userId as UserId),
    ).length
    return on === 0 ? false : on === ids.length ? true : "mixed"
  }
  /** Puts a person on every selected task, or takes them off every one when all have them. */
  const assign = (userId: string) => {
    const ids = [...props.selection.selected()] as Array<TaskId>
    const name = props.data.memberNames().get(userId) ?? ""
    const taskName = props.data.taskName
    const on = assigned(userId) !== true
    const change = [userId as UserId]
    props.data
      .bulk({ _tag: "assign", taskIds: ids, add: on ? change : [], remove: on ? [] : change })
      .then(
        () =>
          announce(
            on
              ? ids.length === 1
                ? t`Assigned ${taskName(ids[0] ?? "")} to ${name}.`
                : t`Assigned ${ids.length} tasks to ${name}.`
              : ids.length === 1
                ? t`Unassigned ${name} from ${taskName(ids[0] ?? "")}.`
                : t`Unassigned ${name} from ${ids.length} tasks.`,
          ),
        // The mutation's toast says it failed.
        () => undefined,
      )
  }
  /** Takes everyone off the selected tasks. */
  const unassignAll = () => {
    const ids = [...props.selection.selected()] as Array<TaskId>
    const taskName = props.data.taskName
    const everyone = new Set(ids.flatMap((id) => props.data.tasks().get(id)?.assignees ?? []))
    if (everyone.size === 0) return
    props.data.bulk({ _tag: "assign", taskIds: ids, add: [], remove: [...everyone] }).then(
      () =>
        announce(
          ids.length === 1
            ? t`Took everyone off ${taskName(ids[0] ?? "")}.`
            : t`Took everyone off ${ids.length} tasks.`,
        ),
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
      {/* In the page's flow at its end, held at the bottom of what scrolls: centred on the page,
          not on the window, and the columns or rows end above it instead of under it. */}
      <div class="pointer-events-none sticky bottom-0 z-40 flex shrink-0 justify-center px-4 pt-2 pb-4 md:pb-6">
        <div
          role="toolbar"
          aria-label={t`Selected tasks`}
          ref={(bar) => bar.addEventListener("keydown", (event) => moveFocus(bar, event))}
          class="pointer-events-auto flex max-w-full min-w-0 items-center gap-1 rounded-xl bg-surface p-1.5 ps-3.5 shadow-lg ring-1 ring-line toast-motion forced-colors:bg-[Canvas] forced-colors:outline-1 forced-colors:outline-solid"
        >
          <span class="flex flex-col pe-2">
            <span class="text-base font-medium whitespace-nowrap text-fg-strong tabular-nums">
              {plural(count(), { one: "# selected", other: "# selected" })}
            </span>
            {/* How to add more: the board shows no boxes until a selection starts. */}
            <span class="text-xs text-fg-subtle max-md:hidden">
              {props.unit === "row"
                ? t`Press X to add a row · Shift+click to select a range`
                : t`${modKey()}+click or X to add a card · Shift+click to select a range`}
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
                <Button {...trigger} size="sm" variant="ghost" icon={ArrowRightLeft}>
                  {t`Move to`}
                </Button>
              )}
            />
            {/* The task panel's picker: a search, the person first, and "Nobody". */}
            <Popover
              placement="top"
              label={t`Assign`}
              class="w-72"
              trigger={(trigger) => (
                <Button {...trigger} size="sm" variant="ghost" icon={UserPlus}>
                  {t`Assign`}
                </Button>
              )}
            >
              <PeoplePicker
                members={props.data.members.data ?? []}
                checked={assigned}
                onToggle={assign}
                onNobody={unassignAll}
              />
            </Popover>
            <Show when={(props.labels?.length ?? 0) > 0}>
              <Menu
                placement="top-start"
                entries={(props.labels ?? []).map((target) => ({
                  type: "checkbox" as const,
                  label: target.name,
                  color: target.color,
                  checked: onAll(target),
                  onChange: (on: boolean) => label(target, on),
                }))}
                trigger={(trigger) => (
                  <Button {...trigger} size="sm" variant="ghost" icon={Tag}>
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
      </div>
    </Show>
  )
}
