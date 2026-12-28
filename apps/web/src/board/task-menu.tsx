import type { TaskId } from "@audit/domain/ids"
import type { Label } from "@audit/domain/projects/schema"
import type { TaskCard } from "@audit/domain/tasks/schema"
import type { ContextMenuProps, MenuEntry } from "@audit/kit/menu"
import { entityActions } from "@audit/web-core/actions/entity"
import { mutate } from "@audit/web-core/actions/run"
import { updateCardMutation } from "@audit/web-core/board/mutations"
import { taskPageHref } from "@audit/web-core/entity-links"
import { keys, taskDetailQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import ArrowRightLeft from "lucide-solid/icons/arrow-right-left"
import SquareCheck from "lucide-solid/icons/square-check"
import SquareX from "lucide-solid/icons/square-x"
import Tag from "lucide-solid/icons/tag"
import { createSelector, createSignal } from "solid-js"
import { actionEntries } from "../actions/entity-menu.tsx"
import type { BoardData } from "./board-data.ts"
import type { BoardKeyboard } from "./board-keyboard.ts"
import type { BoardSelection } from "./board-selection.ts"

export interface TaskMenuOptions {
  readonly data: () => Pick<BoardData, "session" | "members" | "tasks" | "taskName">
  readonly editable: () => boolean
  /** The project's labels the menu and `L` put on a task; none where projects mix. */
  readonly labels: () => ReadonlyArray<Label> | undefined
  /** Where projects mix (My tasks): the menu names a task with its project. */
  readonly mixed: () => boolean
  readonly selection: () => BoardSelection
  readonly keyboard: () => BoardKeyboard
  readonly onOpen: (task: TaskCard) => void
  /** "Move to": where a task can go, the one it is in, and the move itself, which says so. */
  readonly move: {
    readonly targets: () => ReadonlyArray<{ readonly id: string; readonly name: string }>
    readonly current: (task: TaskCard) => string
    readonly to: (ids: ReadonlyArray<string>, target: string) => void
  }
  /** The board's Position submenu, after Labels. */
  readonly extra?: (id: string) => MenuEntry
}

/**
 * The one menu of a board's cards or a list's rows, built for the task it opens on and only
 * while it is open: a card or row carries a plain "…" button instead of a menu of its own. `L` on
 * a task opens its labels alone.
 */
export const createTaskMenu = (options: TaskMenuOptions) => {
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const [menuTick, setMenuTick] = createSignal(0)
  /** The task's detail, which some actions need, asked for as the menu opens. */
  const prefetch = (id: string) =>
    void queryClient
      .prefetchQuery(taskDetailQuery(id as TaskId))
      .then(() => setMenuTick((tick) => tick + 1))
  const taskMenu = (task: TaskCard): ReadonlyArray<MenuEntry> => {
    menuTick()
    const editable = options.editable()
    return actionEntries(
      entityActions(
        {
          queryClient,
          navigate: (href) => {
            // Once the menu let go: while it is open it holds focus, and would take it back from
            // the panel.
            if (href === taskPageHref(task)) afterMenu = () => options.onOpen(task)
            else void navigate({ href })
          },
        },
        // No `columns`: "Move to" is the page's own (below), which moves at once, says so and
        // keeps focus on the task.
        { kind: "task", task, within: options.mixed() ? undefined : task.projectSlug },
        {
          me: options.data().session.data ?? undefined,
          task: {
            detail: { data: queryClient.getQueryData(keys.task(task.id)), pending: false },
            members: {
              data: options.data().members.data,
              pending: options.data().members.isPending,
            },
          },
        },
      ),
      (action) => editable || ["open", "watch", "copy-link", "copy-key"].includes(action.id),
    )
  }
  const moveEntry = (task: TaskCard): MenuEntry => ({
    type: "submenu",
    label: t`Move to`,
    icon: ArrowRightLeft,
    entries: options.move
      .targets()
      .filter((target) => target.id !== options.move.current(task))
      .map((target) => ({
        label: target.name,
        onSelect: () => options.move.to([task.id], target.id),
      })),
  })

  /** Each label as a check: on the task or not. */
  const labelEntries = (task: TaskCard): ReadonlyArray<MenuEntry> =>
    (options.labels() ?? []).map((label) => ({
      type: "checkbox" as const,
      label: label.name,
      color: label.color,
      checked: task.labels.includes(label.id),
      onChange: (checked: boolean) =>
        mutate(queryClient, updateCardMutation(queryClient, task.boardId), {
          taskId: task.id,
          version: task.version,
          labels: checked
            ? [...task.labels, label.id]
            : task.labels.filter((id) => id !== label.id),
        }),
    }))

  const [menuFor, setMenuFor] = createSignal<string>()
  const [menuOpen, setMenuOpen] = createSignal(false)
  /** The menu `L` opened: the task's labels alone. */
  const [labelsOnly, setLabelsOnly] = createSignal(false)
  const labelled = () => options.editable() && (options.labels()?.length ?? 0) > 0
  /** What a menu entry does once the menu has closed. */
  let afterMenu: (() => void) | undefined
  let openMenuAt: ((anchor: HTMLElement, fromKeyboard: boolean) => void) | undefined
  /** The "…" (or title, for `L`) the menu opened under; none for a right click. */
  let anchor: HTMLElement | undefined
  const openUnder = (element: HTMLElement, fromKeyboard: boolean) => {
    anchor = element
    openMenuAt?.(element, fromKeyboard)
  }

  const entries = (): ReadonlyArray<MenuEntry> => {
    const id = menuFor()
    const task = id === undefined ? undefined : options.data().tasks().get(id)
    if (id === undefined || task === undefined) return []
    if (labelsOnly()) return labelEntries(task)
    const selected = options.selection().selected().has(id)
    // A selection only leads to writes: who cannot write is not offered one.
    return options.editable()
      ? [
          {
            label: selected ? t`Deselect` : t`Select`,
            icon: selected ? SquareX : SquareCheck,
            onSelect: () => options.selection().toggle(id, !selected),
          },
          { type: "separator" as const },
          moveEntry(task),
          ...(labelled()
            ? [
                {
                  type: "submenu" as const,
                  label: t`Labels`,
                  icon: Tag,
                  shortcut: "L",
                  entries: labelEntries(task),
                },
              ]
            : []),
          ...(options.extra === undefined ? [] : [options.extra(id)]),
          ...taskMenu(task),
        ]
      : taskMenu(task)
  }

  /** The props of the `ContextMenu` around every card or row. */
  const menu: Omit<ContextMenuProps, "children" | "class"> = {
    get entries() {
      return entries()
    },
    accepts: (target) => {
      const id = target.closest<HTMLElement>("[data-task-id]")?.dataset["taskId"]
      if (id === undefined) return false
      // The menu keeps the task it opened for until it closes.
      if (!menuOpen()) setMenuFor(id)
      return true
    },
    get label() {
      return labelsOnly()
        ? t`Labels of ${options.data().taskName(menuFor() ?? "")}`
        : t`Actions for ${options.data().taskName(menuFor() ?? "")}`
    },
    onOpenChange: (open) => {
      setMenuOpen(open)
      if (!open) setLabelsOnly(false)
      if (open) return
      const then = afterMenu
      const opener = anchor
      afterMenu = undefined
      anchor = undefined
      if (then !== undefined) return then()
      // Back to the "…" it opened from while that is still there; else to the task, or the one
      // now in its place (`keep`), the "…" having been drawn again or the task gone.
      if (opener?.isConnected === true) {
        requestAnimationFrame(() => {
          if (opener.isConnected) opener.focus({ preventScroll: true })
          else if (menuFor() !== undefined) options.keyboard().keep(menuFor()!)
        })
        return
      }
      const id = menuFor()
      if (id !== undefined) options.keyboard().keep(id)
    },
    opener: (openAt) => (openMenuAt = openAt),
  }

  return {
    menu,
    /** Whether the menu is open on this task, for its "…" button. */
    hasMenu: createSelector(() => (menuOpen() ? menuFor() : undefined)),
    prefetch,
    /** Opens the menu under a task's "…" button. */
    openAt: openUnder,
    /** A key on a task's title: `L` opens its labels, the rest are the board's keys. */
    titleKey: (event: KeyboardEvent, id: string) => {
      if (event.key === "l" && !event.altKey && !event.ctrlKey && !event.metaKey && labelled()) {
        event.preventDefault()
        setMenuFor(id)
        setLabelsOnly(true)
        openUnder(event.currentTarget as HTMLElement, true)
        return
      }
      options.keyboard().titleKey(event, id)
    },
  }
}

export type TaskMenu = ReturnType<typeof createTaskMenu>
