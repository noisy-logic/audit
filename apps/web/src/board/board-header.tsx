import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { DuePreset } from "@audit/domain/tasks/schema"
import { Button, IconButton } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { FilterBar, type ActiveFilters } from "@audit/kit/filter-bar"
import { Menu } from "@audit/kit/menu"
import { PageHeader } from "@audit/kit/page"
import { announce } from "@audit/web-core/announce"
import { priorityNames } from "@audit/web-core/tasks/labels"
import { PRIORITY_ORDER } from "@audit/web-core/tasks/search"
import { plural, t } from "@lingui/core/macro"
import Ellipsis from "lucide-solid/icons/ellipsis"
import Pencil from "lucide-solid/icons/pencil"
import Plus from "lucide-solid/icons/plus"
import Trash2 from "lucide-solid/icons/trash"
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js"
import type { BoardData } from "./board-data.ts"
import type { BoardDialogs } from "./board-dialogs.tsx"
import { duePresetOf, type BoardSearch, type UpdateSearch } from "./board-search.ts"

/**
 * The board's one header row: its name and count, the search and filter pills, the saved views,
 * and New task. Below 1280 px the open panel covers the board's end, so the row keeps clear of it.
 */
export const BoardHeader = (props: {
  project: ProjectSummary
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
  // Each new count is said, so a screen reader hears what the filters left.
  createEffect(
    on(
      () => (data().view.isPlaceholderData ? undefined : data().shown()),
      (count) => {
        if (count !== undefined && data().filtered())
          announce(t`Showing ${count} of ${data().all()} tasks`)
      },
      { defer: true },
    ),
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
        title={
          <>
            <span class="sr-only">{t`${props.project.name} board`}</span>
            <span aria-hidden="true">{props.project.name}</span>
          </>
        }
        count={
          data().filtered()
            ? t`Showing ${data().shown()} of ${data().all()}`
            : plural(data().all(), { one: "# task", other: "# tasks" })
        }
        actions={
          <Show when={props.editable && !props.phone}>
            {/* Short of room (the panel open beside it), the button keeps its icon only. */}
            <Button
              variant="primary"
              icon={Plus}
              class="@max-header:hidden"
              onClick={() => props.update({ new: "task" })}
            >
              {t`New task`}
            </Button>
            <IconButton
              variant="primary"
              icon={Plus}
              label={t`New task`}
              class="@header:hidden"
              onClick={() => props.update({ new: "task" })}
            />
          </Show>
        }
        toolbar={
          <FilterBar
            search={text()}
            onSearchChange={typeText}
            searchLabel={t`Search this board`}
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
            end={
              <Show when={data().filtered() && props.search.view === undefined}>
                <Button size="sm" variant="ghost" onClick={() => props.dialogs.saveView()}>
                  {t`Save view`}
                </Button>
              </Show>
            }
            after={
              <>
                <Show when={savedViews().length > 0}>
                  <SegmentedControl
                    label={t`Saved views`}
                    value={props.search.view ?? ""}
                    onChange={(value) => {
                      const saved = savedViews().find((candidate) => candidate.id === value)
                      props.setSearch(
                        saved === undefined ? {} : { ...saved.filter, view: saved.id },
                      )
                    }}
                    options={[
                      { value: "", label: t`All tasks` },
                      ...savedViews().map((saved) => ({ value: saved.id, label: saved.name })),
                    ]}
                  />
                </Show>
                <Show when={props.dialogs.currentView() !== undefined && props.online}>
                  <Menu
                    placement="bottom-end"
                    entries={[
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
                    ]}
                    trigger={(trigger) => (
                      <IconButton
                        {...trigger}
                        label={t`Options for the view ${props.dialogs.currentView()?.name ?? ""}`}
                        icon={Ellipsis}
                        size="sm"
                      />
                    )}
                  />
                </Show>
              </>
            }
          />
        }
      />
    </div>
  )
}
