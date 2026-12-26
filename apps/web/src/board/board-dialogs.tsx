import type { ColumnId } from "@audit/domain/ids"
import type { SavedFilter, TaskCard } from "@audit/domain/tasks/schema"
import { Button } from "@audit/kit/button"
import { ConfirmDialog, Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import type { MenuEntry } from "@audit/kit/menu"
import { announce } from "@audit/web-core/announce"
import { callApi } from "@audit/web-core/api"
import { locate, taskNumber } from "@audit/web-core/board/model"
import { keys } from "@audit/web-core/queries"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { createEffect, createSignal, createUniqueId, type Accessor, type JSX } from "solid-js"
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
  readonly showAdded: (task: Pick<TaskCard, "id" | "key" | "title">) => void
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

  const [savingView, setSavingView] = createSignal(false)
  const saveView = async (name: string) => {
    const saved = await callApi((api) =>
      api.tasks.createSavedFilter({
        params: { projectId: scope.project.id },
        payload: { name, filter: data.filters() },
      }),
    )
    await queryClient.invalidateQueries({ queryKey: keys.savedFilters(scope.project.id) })
    options.update({ view: saved.id }, true)
  }
  const currentView = () =>
    data.savedViews.data?.find((candidate) => candidate.id === scope.search().view)
  const [viewEdit, setViewEdit] = createSignal<"rename" | "delete">()
  const renameView = async (name: string) => {
    const old = currentView()
    if (old === undefined) return
    await callApi((api) =>
      api.tasks.renameSavedFilter({ params: { filterId: old.id }, payload: { name } }),
    )
    await queryClient.invalidateQueries({ queryKey: keys.savedFilters(scope.project.id) })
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
    await queryClient.invalidateQueries({ queryKey: keys.savedFilters(scope.project.id) })
    options.clear()
    announce(t`Deleted the view ${old.name}.`)
  }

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
      onSelect: () => setColumnEdit({ kind: "rename", name: column.name, id: column.id }),
    },
    {
      label: t`Set a limit…`,
      onSelect: () =>
        setColumnEdit({ kind: "limit", name: column.name, limit: column.wipLimit, id: column.id }),
    },
    { type: "separator" },
    {
      label: t`Move left`,
      disabled: index === 0,
      onSelect: () => void moveColumn(column.id, index - 1),
    },
    {
      label: t`Move right`,
      disabled: index === data.columns().length - 1,
      onSelect: () => void moveColumn(column.id, index + 1),
    },
  ]

  const showAdded = (task: Pick<TaskCard, "id" | "key" | "title">) => {
    const column = locate(data.lanes(), task.id)
    if (column === undefined) {
      toast({
        title: t`Added ${task.key}`,
        description: task.title,
        action: {
          label: t`Open`,
          onClick: () => options.update({ task: Number(taskNumber(task.key)), comment: undefined }),
        },
      })
      return
    }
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

  return {
    element,
    currentView,
    saveView: () => setSavingView(true),
    editView: setViewEdit,
    newColumn: () => setColumnEdit({ kind: "new" }),
    columnMenu,
    showAdded,
  }
}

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
  createEffect(() => {
    if (props.open) setName(props.renaming ?? "")
  })
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const value = name().trim()
    if (value === "") {
      setError(t`Give the view a name.`)
      return
    }
    setPending(true)
    try {
      await props.onSave(value)
      setName("")
      props.onOpenChange(false)
    } catch {
      setError(t`Could not save the view. Try again.`)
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
      description={t`Only you see it; switch to it from the board.`}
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
            value={name()}
            maxLength={80}
            autocomplete="off"
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </Field>
      </form>
    </Dialog>
  )
}
