import type { BoardId } from "@audit/domain/ids"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { DuePreset } from "@audit/domain/tasks/schema"
import { Button, IconButton } from "@audit/kit/button"
import { FilterBar, type ActiveFilters } from "@audit/kit/filter-bar"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { PageHeader } from "@audit/kit/page"
import { announce } from "@audit/web-core/announce"
import { priorityNames } from "@audit/web-core/tasks/labels"
import { PRIORITY_ORDER } from "@audit/web-core/tasks/search"
import { plural, t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import BookmarkPlus from "lucide-solid/icons/bookmark-plus"
import ChevronDown from "lucide-solid/icons/chevron-down"
import Pencil from "lucide-solid/icons/pencil"
import Plus from "lucide-solid/icons/plus"
import Trash2 from "lucide-solid/icons/trash"
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import type { BoardData } from "./board-data.ts"
import type { BoardDialogs } from "./board-dialogs.tsx"
import { duePresetOf, type BoardSearch, type UpdateSearch } from "./board-search.ts"
import { boardColumnsQuery } from "./columns-query.ts"

/**
 * The board's one header row: its name and count, the saved views as one menu, the search and
 * filter pills, and New task. Below 1280 px the open panel covers the board's end, so the row
 * keeps clear of it.
 */
export const BoardHeader = (props: {
  project: ProjectSummary
  boardId: BoardId
  search: BoardSearch
  setSearch: (next: BoardSearch) => void
  update: UpdateSearch
  data: BoardData
  dialogs: BoardDialogs
  editable: boolean
  online: boolean
  phone: boolean
  /** The width the panel covers at the row's end. */
  cover: number | undefined
}) => {
  const data = () => props.data
  // The field shows what is typed at once; the address follows once typing pauses.
  const [text, setText] = createSignal(props.search.text ?? "")
  createEffect(
    on(
      () => props.search.text,
      (value) => setText(value ?? ""),
      { defer: true },
    ),
  )
  let typing: number | undefined
  const typeText = (value: string) => {
    setText(value)
    window.clearTimeout(typing)
    typing = window.setTimeout(
      () =>
        props.update(
          { text: value.trim() === "" ? undefined : value.trim(), view: undefined },
          true,
        ),
      250,
    )
  }
  onCleanup(() => window.clearTimeout(typing))
  // The board's size without filters: the same query as `data().all()`, read here to know when
  // it is in. Until then the total would be the filtered count, so nothing is said yet.
  const total = useQuery(() => ({
    ...boardColumnsQuery(props.boardId),
    enabled: data().filtered(),
  }))
  /** What the filters left, once the board and its total are in. */
  const summary = createMemo(
    () => {
      if (data().view.data === undefined || data().view.isPlaceholderData) return undefined
      const count = data().shown()
      if (!data().filtered())
        return {
          filtered: false,
          text: plural(count, { one: "Showing all # task", other: "Showing all # tasks" }),
        }
      if (!total.isSuccess) return undefined
      return { filtered: true, text: t`Showing ${count} of ${data().all()} tasks` }
    },
    undefined,
    { equals: (a, b) => a?.text === b?.text },
  )
  // Each new count under filters is said, and so is their end, so a screen reader hears what the
  // filters left and that the board is whole again. The first count, as the board opens, is not.
  let wasFiltered: boolean | undefined
  createEffect(
    on(summary, (next) => {
      if (next === undefined) return
      if (wasFiltered !== undefined && (next.filtered || wasFiltered)) announce(next.text)
      wasFiltered = next.filtered
    }),
  )

  const activeFilters = (): ActiveFilters => {
    const query = data().filters()
    const due = duePresetOf(query)
    return {
      assignee: query.assigneeId === undefined ? [] : [query.assigneeId],
      priority: query.priority === undefined ? [] : [query.priority],
      due: due === undefined ? [] : [due],
      tag: query.tag === undefined ? [] : [query.tag],
      label: query.labelId === undefined ? [] : [query.labelId],
    }
  }
  const setFilters = (next: ActiveFilters) => {
    const due = next["due"]?.[0] as DuePreset | undefined
    props.update({
      assigneeId: next["assignee"]?.[0],
      priority: next["priority"]?.[0],
      tag: next["tag"]?.[0],
      labelId: next["label"]?.[0],
      // The preset itself, read on the day the board or a saved view opens; never fixed dates.
      due,
      dueAfter: undefined,
      dueBefore: undefined,
      view: undefined,
    })
  }
  // Tags carried by tasks, nested ones included (`area/sub` filters `area/sub/…` too).
  const flatTags = createMemo(() =>
    (data().tags.data ?? []).filter((tag) => tag.tasks > 0).map((tag) => tag.path),
  )
  const me = () => data().me()
  const labels = () => data().labels.data ?? []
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
            <span class="sr-only">{t`${props.project.name!} board`}</span>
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
            search={text()}
            onSearchChange={typeText}
            searchLabel={t`Search this board`}
            searchPlaceholder={t`Search titles and #numbers`}
            filters={[
              {
                id: "assignee",
                label: t`Assignee`,
                single: true,
                options: [
                  ...(me() === undefined ? [] : [{ value: me() as string, label: t`Me` }]),
                  ...(data().members.data ?? [])
                    .filter((member) => member.userId !== me() && member.deactivatedAt === null)
                    .map((member) => ({ value: member.userId, label: member.displayName })),
                ],
              },
              {
                id: "priority",
                label: t`Priority`,
                single: true,
                options: PRIORITY_ORDER.map((value) => ({
                  value,
                  label: priorityNames()[value],
                })),
              },
              {
                id: "due",
                label: t`Due`,
                single: true,
                options: [
                  { value: "overdue", label: t`Overdue` },
                  { value: "today", label: t`Today` },
                  { value: "week", label: t`Next 7 days` },
                ],
              },
              ...(flatTags().length === 0
                ? []
                : [
                    {
                      id: "tag",
                      label: t`Tag`,
                      single: true,
                      options: flatTags().map((path) => ({ value: path, label: `#${path}` })),
                    },
                  ]),
              ...(labels().length === 0
                ? []
                : [
                    {
                      id: "label",
                      label: t`Label`,
                      single: true,
                      options: labels().map((label) => ({ value: label.id, label: label.name })),
                    },
                  ]),
            ]}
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
  dialogs: BoardDialogs
  onPick: (id: string | undefined) => void
}) => {
  const name = () =>
    props.views.find((view) => view.id === props.current)?.name ??
    (props.filtered ? t`Unsaved filters` : t`All tasks`)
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
            { value: ALL, label: t`All tasks` },
            ...props.views.map((view) => ({ value: view.id, label: view.name })),
          ],
          onChange: (value) => props.onPick(value === ALL ? undefined : value),
          closeOnSelect: true,
        },
        ...(props.online && actions().length > 0
          ? [{ type: "separator" as const }, ...actions()]
          : []),
      ]}
      trigger={(trigger) => (
        <Button
          {...trigger}
          variant="ghost"
          trailing={ChevronDown}
          class="max-w-48 min-w-0 shrink-0 @max-header:max-w-36 max-md:max-w-28 max-md:px-2"
          aria-label={t`View: ${name()}`}
        >
          {name()}
        </Button>
      )}
    />
  )
}
