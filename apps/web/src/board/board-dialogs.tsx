import type { ColumnId, ProjectId } from "@audit/domain/ids"
import type { ListTasksQuery, SavedFilter, TaskCard } from "@audit/domain/tasks/schema"
import { Button } from "@audit/kit/button"
import { ConfirmDialog, Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import type { MenuEntry } from "@audit/kit/menu"
import { announce } from "@audit/web-core/announce"
import { callApi } from "@audit/web-core/api"
import { locate } from "@audit/web-core/board/model"
import { shortTaskRef } from "@audit/domain/projects/refs"
import { keys } from "@audit/web-core/queries"
import { toast } from "@audit/web-core/toast"
import { serverMessage } from "@audit/web-core/errors"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import ArrowLeft from "lucide-solid/icons/arrow-left"
import ArrowRight from "lucide-solid/icons/arrow-right"
import Gauge from "lucide-solid/icons/gauge"
import Pencil from "lucide-solid/icons/pencil"
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  type Accessor,
  type JSX,
} from "solid-js"
import type { BoardColumn, BoardData, BoardScope } from "./board-data.ts"
import type { UpdateSearch } from "./board-search.ts"
import { scrollMotion, type BoardSelection } from "./board-selection.ts"
import { ColumnDialog, type ColumnEdit, type ColumnSave } from "./column-dialog.tsx"
import { NewTaskDialog } from "./new-task-dialog.tsx"

/** The board's dialogs: new task, column name and limit, saving, renaming and deleting a view. */
export interface BoardDialogs {
  readonly element: JSX.Element
  /** The saved view in use, to rename or delete. */
  readonly currentView: Accessor<SavedFilter | undefined>
  readonly saveView: () => void
  readonly editView: (edit: "rename" | "delete") => void
  readonly newColumn: () => void
  /** A column's own entries in its menu: rename, limit, move. */
  readonly columnMenu: (column: BoardColumn, index: number) => ReadonlyArray<MenuEntry>
  /**
   * A task just added comes into view: its column scrolls to it, the board to the column. When
   * the board does not show it (filtered out, or past what is loaded), a notice offers to open it.
   */
  readonly showAdded: (task: Pick<TaskCard, "id" | "projectSlug" | "number" | "title">) => void
}

export const createBoardDialogs = (options: {
  readonly scope: BoardScope
  /** Goes back to the board without filters or view. */
  readonly clear: () => void
  readonly update: UpdateSearch
  readonly data: BoardData
  readonly selection: BoardSelection
  /** May write; offline too, so New task keeps what is typed. */
  readonly writable: Accessor<boolean>
  readonly online: Accessor<boolean>
}): BoardDialogs => {
  const { scope, data } = options
  const queryClient = useQueryClient()
  const views = createViewDialogs({
    projectId: () => scope.project.id,
    view: () => scope.search().view,
    filters: data.filters,
    filtered: data.filtered,
    savedViews: () => data.savedViews.data ?? [],
    update: options.update,
    clear: options.clear,
  })

  const [columnEdit, setColumnEdit] = createSignal<(ColumnEdit & { id?: string }) | undefined>()
  const refreshBoard = () => queryClient.invalidateQueries({ queryKey: ["board", scope.boardId] })
  const saveColumn = async (save: ColumnSave) => {
    const id = columnEdit()?.id as ColumnId | undefined
    if (save.kind === "new") {
      await callApi((api) =>
        api.boards.createColumn({
          params: { boardId: scope.boardId },
          payload: { name: save.name, category: save.category },
        }),
      )
    } else if (id !== undefined) {
      await callApi((api) =>
        api.boards.updateColumn({
          params: { columnId: id },
          payload: save.kind === "rename" ? { name: save.name } : { wipLimit: save.limit },
        }),
      )
    }
    await refreshBoard()
  }
  const moveColumn = async (columnId: string, to: number) => {
    const others = data.columns().filter((column) => column.id !== columnId)
    const after = to === 0 ? null : (others[to - 1]?.id ?? null)
    try {
      await callApi((api) =>
        api.boards.moveColumn({
          params: { columnId: columnId as ColumnId },
          payload: { afterColumnId: after },
        }),
      )
      await refreshBoard()
      const name = data.column(columnId)?.name ?? ""
      announce(t`Moved the ${name} column`)
    } catch {
      toast({ tone: "error", title: t`Could not move the column.` })
    }
  }
  const columnMenu = (column: BoardColumn, index: number): ReadonlyArray<MenuEntry> => [
    {
      label: t`Rename…`,
      icon: Pencil,
      onSelect: () => setColumnEdit({ kind: "rename", name: column.name, id: column.id }),
    },
    {
      label: t`Set a limit…`,
      icon: Gauge,
      onSelect: () =>
        setColumnEdit({ kind: "limit", name: column.name, limit: column.wipLimit, id: column.id }),
    },
    { type: "separator" },
    {
      label: t`Move left`,
      icon: ArrowLeft,
      disabled: index === 0,
      onSelect: () => void moveColumn(column.id, index - 1),
    },
    {
      label: t`Move right`,
      icon: ArrowRight,
      disabled: index === data.columns().length - 1,
      onSelect: () => void moveColumn(column.id, index + 1),
    },
  ]

  const showAdded = (task: Pick<TaskCard, "id" | "projectSlug" | "number" | "title">) => {
    const column = locate(data.lanes(), task.id)
    if (column === undefined) {
      toast({
        title: t`Added ${shortTaskRef(task.number)}`,
        description: task.title,
        action: {
          label: t`Open`,
          onClick: () => options.update({ task: task.number, comment: undefined }),
        },
      })
      return
    }
    // Quick add keeps focus in its field: the new card appearing elsewhere needs saying. On its
    // board, inside its project: by number, as the board's other messages say it.
    announce(t`Added ${shortTaskRef(task.number)}: ${task.title}`)
    options.selection.reveals.get(column)?.(task.id)
    options.selection
      .board()
      ?.querySelector(`[data-column-id="${column}"]`)
      ?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: scrollMotion() })
  }

  const element = (
    <>
      <NewTaskDialog
        open={scope.search().new === "task" && options.writable()}
        online={options.online()}
        onOpenChange={(open) => {
          if (!open) options.update({ new: undefined }, true)
        }}
        boardId={scope.boardId}
        columns={data.columns()}
        members={data.members.data ?? []}
        onCreated={showAdded}
      />
      <ColumnDialog
        edit={columnEdit()}
        onClose={() => setColumnEdit(undefined)}
        onSave={saveColumn}
      />
      {views.element}
    </>
  )

  return {
    element,
    currentView: views.currentView,
    saveView: views.saveView,
    editView: views.editView,
    newColumn: () => setColumnEdit({ kind: "new" }),
    columnMenu,
    showAdded,
  }
}

/** Saving the filters shown as a view of the project, renaming and deleting the view shown. */
export type ViewDialogs = Pick<BoardDialogs, "element" | "currentView" | "saveView" | "editView">

export const createViewDialogs = (options: {
  readonly projectId: Accessor<ProjectId>
  /** The saved view the address names. */
  readonly view: Accessor<string | undefined>
  readonly filters: Accessor<ListTasksQuery>
  readonly filtered: Accessor<boolean>
  readonly savedViews: Accessor<ReadonlyArray<SavedFilter>>
  readonly update: (patch: { view: string }, replace?: boolean) => void
  /** Goes back to the page without filters or view. */
  readonly clear: () => void
}): ViewDialogs => {
  const queryClient = useQueryClient()
  const [savingView, setSavingView] = createSignal(false)
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: keys.savedFilters(options.projectId()) })
  const saveView = async (name: string) => {
    const saved = await callApi((api) =>
      api.tasks.createSavedFilter({
        params: { projectId: options.projectId() },
        payload: { name, filter: options.filters() },
      }),
    )
    await refresh()
    options.update({ view: saved.id }, true)
  }
  // The view named in the address; else (no view named, or one deleted since) a view whose
  // filters are exactly the ones shown, so the same filters are never offered for saving twice.
  const currentView = createMemo(() => {
    const views = options.savedViews()
    const named = views.find((candidate) => candidate.id === options.view())
    if (named !== undefined || !options.filtered()) return named
    const shown = filterKey(options.filters())
    return views.find((candidate) => filterKey(candidate.filter) === shown)
  })
  const [viewEdit, setViewEdit] = createSignal<"rename" | "delete">()
  const renameView = async (name: string) => {
    const old = currentView()
    if (old === undefined) return
    await callApi((api) =>
      api.tasks.renameSavedFilter({ params: { filterId: old.id }, payload: { name } }),
    )
    await refresh()
    announce(t`Renamed the view to ${name}.`)
  }
  const deleteView = async () => {
    const old = currentView()
    if (old === undefined) return
    try {
      await callApi((api) => api.tasks.deleteSavedFilter({ params: { filterId: old.id } }))
    } catch {
      toast({ tone: "error", title: t`Could not delete the view.` })
      return
    }
    await refresh()
    options.clear()
    announce(t`Deleted the view ${old.name}.`)
  }
  const element = (
    <>
      <SaveViewDialog open={savingView()} onOpenChange={setSavingView} onSave={saveView} />
      <SaveViewDialog
        open={viewEdit() === "rename"}
        renaming={currentView()?.name}
        onOpenChange={(open) => setViewEdit(open ? "rename" : undefined)}
        onSave={renameView}
      />
      <ConfirmDialog
        open={viewEdit() === "delete"}
        onOpenChange={(open) => setViewEdit(open ? "delete" : undefined)}
        title={t`Delete the view “${currentView()?.name ?? ""}”?`}
        description={t`The tasks stay as they are.`}
        confirmLabel={t`Delete view`}
        danger
        onConfirm={deleteView}
      />
    </>
  )
  return { element, currentView, saveView: () => setSavingView(true), editView: setViewEdit }
}

/** Filters as one comparable string: keys in order, unset ones left out. */
const filterKey = (query: ListTasksQuery) =>
  JSON.stringify(
    Object.entries(query)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  )

/** The longest name a view may have (the server's limit). */
const VIEW_NAME_MAX = 80

/** Names the filters shown now as a saved view of the project, or gives a saved view a new name. */
const SaveViewDialog = (props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (name: string) => Promise<unknown>
  /** The name of the view being renamed. */
  renaming?: string
}) => {
  const formId = createUniqueId()
  const [name, setName] = createSignal("")
  /** The old name was selected since the dialog opened. */
  let selected = false
  createEffect(() => {
    if (!props.open) return
    setName(props.renaming ?? "")
    selected = false
  })
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<string>()
  let input: HTMLInputElement | undefined
  const refuse = (message: string) => {
    setError(message)
    input?.focus()
  }
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const value = name().trim()
    if (value === "") return refuse(t`Give the view a name.`)
    if (value.length > VIEW_NAME_MAX)
      return refuse(t`Keep the name to ${VIEW_NAME_MAX} characters; it has ${value.length}.`)
    setPending(true)
    try {
      await props.onSave(value)
      setName("")
      props.onOpenChange(false)
    } catch (caught) {
      setError(serverMessage(caught) ?? t`Could not save the view. Try again.`)
    } finally {
      setPending(false)
    }
  }
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        setError(undefined)
        props.onOpenChange(open)
      }}
      title={props.renaming === undefined ? t`Save view` : t`Rename view`}
      description={t`Only you see it; switch to it from the Views menu.`}
      footer={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="primary" loading={pending()}>
            {props.renaming === undefined ? t`Save view` : t`Rename`}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(event) => void submit(event)}>
        <Field label={t`Name`} error={error()}>
          <Input
            ref={(element: HTMLInputElement) => (input = element)}
            value={name()}
            autocomplete="off"
            // Renaming starts with the old name selected, so typing replaces it; later focus
            // (back from another window) leaves the text as it is.
            onFocus={(event) => {
              if (props.renaming === undefined || selected) return
              selected = true
              event.currentTarget.select()
            }}
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </Field>
      </form>
    </Dialog>
  )
}
