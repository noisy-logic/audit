import type { BoardId } from "@audit/domain/ids"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Button, IconButton } from "@audit/kit/button"
import { FilterBar, type ActiveFilters } from "@audit/kit/filter-bar"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { PageHeader } from "@audit/kit/page"
import { announce } from "@audit/web-core/announce"
import { plural, t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import Bookmark from "lucide-solid/icons/bookmark"
import BookmarkPlus from "lucide-solid/icons/bookmark-plus"
import ChevronDown from "lucide-solid/icons/chevron-down"
import Pencil from "lucide-solid/icons/pencil"
import Plus from "lucide-solid/icons/plus"
import Trash2 from "lucide-solid/icons/trash"
import { createEffect, createMemo, on } from "solid-js"
import type { BoardData } from "./board-data.ts"
import type { BoardDialogs } from "./board-dialogs.tsx"
import type { BoardSearch, UpdateSearch } from "./board-search.ts"
import { boardColumnsQuery } from "./columns-query.ts"
import {
  activeTaskFilters,
  assigneeOptions,
  createSearchText,
  taskFilters,
  taskFiltersPatch,
} from "./task-filters.ts"

/** What the header reads of a project's tasks: the board's, or the list's. */
export type HeaderData = Pick<
  BoardData,
  "me" | "filters" | "filtered" | "shown" | "all" | "members" | "labels" | "savedViews" | "tags"
>

/**
 * The board's one header row: its name and count, the saved views as one menu, the search and
 * filter pills, and New task. Below 1280 px the open panel covers the board's end, so the row
 * keeps clear of it.
 */
export const BoardHeader = (props: {
  project: ProjectSummary
  boardId: BoardId
  /** The page's name for screen readers: "Engineering board". */
  label: string
  searchLabel: string
  search: BoardSearch
  setSearch: (next: BoardSearch) => void
  update: UpdateSearch
  data: HeaderData
  /** The tasks under the filters are in, not a placeholder. */
  ready: boolean
  dialogs: Pick<BoardDialogs, "currentView" | "saveView" | "editView">
  editable: boolean
  online: boolean
  phone: boolean
  /** The width the panel covers at the row's end. */
  cover: number | undefined
  /** The page's own entries in the view menu, under "Layout" (the list's grouping). */
  viewEntries?: ReadonlyArray<MenuEntry>
}) => {
  const data = () => props.data
  const search = createSearchText(
    () => props.search.text,
    (text) => props.update({ text, view: undefined }, true),
  )
  // The board's size without filters: the same query as `data().all()`, read here to know when
  // it is in. Until then the total would be the filtered count, so nothing is said yet.
  const total = useQuery(() => ({
    ...boardColumnsQuery(props.boardId),
    enabled: data().filtered(),
  }))
  /** What the filters left, once the board and its total are in, and the filters it is for. */
  const summary = createMemo(
    () => {
      if (!props.ready) return undefined
      const count = data().shown()
      const filters = JSON.stringify(data().filters())
      if (!data().filtered())
        return {
          filters,
          filtered: false,
          text: plural(count, { one: "Showing all # task", other: "Showing all # tasks" }),
        }
      if (!total.isSuccess) return undefined
      return { filters, filtered: true, text: t`Showing ${count} of ${data().all()} tasks` }
    },
    undefined,
    { equals: (a, b) => a?.text === b?.text && a?.filters === b?.filters },
  )
  // The count is said once the person changed the filters, and so is their end, so a screen
  // reader hears what the filters left and that the board is whole again. Counts that change by
  // themselves (a task deleted, someone else's new task) are not said: the change has its own
  // notice, or is not the person's doing. The first count, as the board opens, is not said either.
  let heard: { filters: string; filtered: boolean } | undefined
  createEffect(
    on(summary, (next) => {
      if (next === undefined) return
      if (
        heard !== undefined &&
        next.filters !== heard.filters &&
        (next.filtered || heard.filtered)
      )
        announce(next.text)
      heard = next
    }),
  )

  const activeFilters = (): ActiveFilters => {
    const query = data().filters()
    return {
      assignee: query.assigneeId === undefined ? [] : [query.assigneeId],
      ...activeTaskFilters(query),
    }
  }
  const setFilters = (next: ActiveFilters) =>
    props.update({ assigneeId: next["assignee"]?.[0], ...taskFiltersPatch(next), view: undefined })
  const savedViews = () => data().savedViews.data ?? []

  return (
    <div
      class="@container px-4 py-3 md:px-8 lg:px-10"
      style={{
        "padding-inline-end": props.cover === undefined ? undefined : `${props.cover}px`,
      }}
    >
      <PageHeader
        size="compact"
        phoneTitle={false}
        title={
          <>
            <span class="sr-only">{props.label}</span>
            <span aria-hidden="true">{props.project.name!}</span>
          </>
        }
        count={
          data().filtered()
            ? t`Showing ${data().shown()} of ${data().all()}`
            : plural(data().all(), { one: "# task", other: "# tasks" })
        }
        // Nothing on phones (the top bar has New task): an empty slot would wrap to a row of its own.
        actions={
          props.editable && !props.phone ? (
            <>
              {/* Short of room (the panel open beside it), the button keeps its icon only. */}
              <Button
                variant="primary"
                icon={Plus}
                class="@max-header-label:hidden"
                onClick={() => props.update({ new: "task" })}
              >
                {t`New task`}
              </Button>
              <IconButton
                variant="primary"
                icon={Plus}
                label={t`New task`}
                class="@header-label:hidden"
                onClick={() => props.update({ new: "task" })}
              />
            </>
          ) : undefined
        }
        toolbar={
          <FilterBar
            search={search.text()}
            onSearchChange={search.type}
            searchLabel={props.searchLabel}
            searchPlaceholder={t`Search tasks`}
            filters={[
              {
                id: "assignee",
                label: t`Assignee`,
                single: true,
                options: assigneeOptions(data().members.data ?? [], data().me()),
              },
              ...taskFilters({
                tags: data().tags.tags.data ?? [],
                labels: data().labels.data ?? [],
                project: true,
                due: activeFilters()["due"]?.[0],
              }),
            ]}
            onMenuOpen={data().tags.want}
            active={activeFilters()}
            onActiveChange={setFilters}
            searchWidth="fixed"
            size="base"
            // At the end, where a name that changes with the filters moves nothing else.
            end={
              <ViewsMenu
                views={savedViews()}
                current={props.dialogs.currentView()?.id}
                filtered={data().filtered()}
                online={props.online}
                dialogs={props.dialogs}
                extra={props.viewEntries ?? []}
                onPick={(id) => {
                  const saved = savedViews().find((candidate) => candidate.id === id)
                  props.setSearch(saved === undefined ? {} : { ...saved.filter, view: saved.id })
                }}
              />
            }
          />
        }
      />
    </div>
  )
}

/** The value of "All tasks" among the views: no filters at all. */
const ALL = "all"

/**
 * The saved views as one button named after the view shown ("All tasks", a view's name, or
 * "Unsaved filters"), so the header keeps its row however many views there are and however long
 * their names. Its menu switches views and holds what can be done with them: save the filters
 * shown, rename or delete the view shown.
 */
const ViewsMenu = (props: {
  views: ReadonlyArray<{ readonly id: string; readonly name: string }>
  current: string | undefined
  filtered: boolean
  online: boolean
  dialogs: Pick<BoardDialogs, "saveView" | "editView">
  extra: ReadonlyArray<MenuEntry>
  onPick: (id: string | undefined) => void
}) => {
  const name = () =>
    props.views.find((view) => view.id === props.current)?.name ??
    (props.filtered ? t`Unsaved filters` : t({ context: "views", message: "All tasks" }))
  const actions = (): Array<MenuEntry> => [
    ...(props.filtered && props.current === undefined
      ? [
          {
            label: t`Save as a view…`,
            icon: BookmarkPlus,
            onSelect: () => props.dialogs.saveView(),
          },
        ]
      : []),
    ...(props.current === undefined
      ? []
      : [
          {
            label: t`Rename view…`,
            icon: Pencil,
            onSelect: () => props.dialogs.editView("rename"),
          },
          {
            label: t`Delete view…`,
            icon: Trash2,
            danger: true,
            onSelect: () => props.dialogs.editView("delete"),
          },
        ]),
  ]
  return (
    <Menu
      entries={[
        {
          type: "radio",
          // Filters that match no view check nothing: "All tasks" would say they are not there.
          value: props.current ?? (props.filtered ? "" : ALL),
          options: [
            { value: ALL, label: t({ context: "views", message: "All tasks" }) },
            ...props.views.map((view) => ({ value: view.id, label: view.name })),
          ],
          onChange: (value) => props.onPick(value === ALL ? undefined : value),
          closeOnSelect: true,
        },
        ...(props.extra.length > 0
          ? [
              { type: "separator" as const },
              { type: "group" as const, label: t`Layout`, entries: props.extra },
            ]
          : []),
        ...(props.online && actions().length > 0
          ? [{ type: "separator" as const }, ...actions()]
          : []),
      ]}
      trigger={(trigger) => (
        <Button
          {...trigger}
          variant="ghost"
          icon={Bookmark}
          trailing={ChevronDown}
          class="max-w-48 min-w-0 shrink-0 @max-header:max-w-36 max-md:max-w-28 max-md:px-2"
          aria-label={t`Views: ${name()}`}
        >
          {name()}
        </Button>
      )}
    />
  )
}
