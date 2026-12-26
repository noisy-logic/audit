import Download from "lucide-solid/icons/download"
import ListChecks from "lucide-solid/icons/list-checks"
import Pencil from "lucide-solid/icons/pencil"
import Plus from "lucide-solid/icons/plus"
import Trash from "lucide-solid/icons/trash"
import UserPlus from "lucide-solid/icons/user-plus"
import { createMemo, createSignal, Show } from "solid-js"
import { Button } from "../../src/button.tsx"
import { LayerCard } from "../../src/card.tsx"
import { EmptyState } from "../../src/empty.tsx"
import { FilterBar, type ActiveFilters } from "../../src/filter-bar.tsx"
import type { MenuEntry } from "../../src/menu.tsx"
import { PageHeader } from "../../src/page.tsx"
import { Pagination } from "../../src/pagination.tsx"
import { cx, page } from "../../src/recipes.ts"
import { DataTable, type Sort } from "../../src/table.tsx"
import { toast } from "../../src/toast.tsx"
import { people, statuses, tasks, type Task } from "../data.ts"
import { sortTasks, taskColumns } from "../sections/data.tsx"

const menu = (task: Task): ReadonlyArray<MenuEntry> => [
  { label: "Edit", icon: Pencil, shortcut: "E", onSelect: () => {} },
  {
    label: "Assign to me",
    icon: UserPlus,
    onSelect: () => toast({ title: `${task.key} assigned to you` }),
  },
  { type: "separator" },
  {
    label: "Delete",
    icon: Trash,
    danger: true,
    onSelect: () => toast({ title: `${task.key} deleted` }),
  },
]

export const TableSample = () => {
  const [search, setSearch] = createSignal("")
  const [active, setActive] = createSignal<ActiveFilters>({})
  const [view, setView] = createSignal("all")
  const [sort, setSort] = createSignal<Sort>({ column: "due", direction: "ascending" })
  const [selected, setSelected] = createSignal<Set<string>>(new Set())
  const [pageNumber, setPageNumber] = createSignal(1)
  const rows = createMemo(() => {
    const query = search().trim().toLowerCase()
    const filtered = tasks.filter((task) => {
      if (view() === "mine" && task.assignee !== "ana") return false
      if (view() === "overdue" && (task.due >= "2026-03-14" || task.status === "done")) return false
      if (query !== "" && !`${task.key} ${task.title}`.toLowerCase().includes(query)) return false
      return Object.entries(active()).every(
        ([id, values]) => values.length === 0 || values.includes(String(task[id as keyof Task])),
      )
    })
    return sortTasks(filtered, sort())
  })
  return (
    <div class={cx(page.frame, page.directory)}>
      <PageHeader
        icon={ListChecks}
        title="Tasks"
        description="Everything assigned across Northwind's projects."
        actions={
          <>
            <Button size="lg" icon={Download} collapse>
              Export
            </Button>
            <Button size="lg" variant="primary" icon={Plus} collapse>
              New task
            </Button>
          </>
        }
      />
      <LayerCard
        class="mt-8"
        flush
        footer={
          <Pagination
            class="w-full"
            page={pageNumber()}
            pageCount={1}
            onPageChange={setPageNumber}
            shown={rows().length}
            total={tasks.length}
          />
        }
      >
        <div class="flex flex-col gap-2 border-b border-hairline p-3">
          <FilterBar
            search={search()}
            onSearchChange={setSearch}
            searchLabel="Search tasks"
            views={{
              label: "Saved views",
              value: view(),
              onChange: setView,
              options: [
                { value: "all", label: "All" },
                { value: "mine", label: "Mine" },
                { value: "overdue", label: "Overdue" },
              ],
            }}
            filters={[
              { id: "status", label: "Status", options: statuses },
              {
                id: "assignee",
                label: "Assignee",
                options: people.map((person) => ({ value: person.id, label: person.name })),
              },
              {
                id: "priority",
                label: "Priority",
                options: [
                  { value: "low", label: "Low" },
                  { value: "medium", label: "Medium" },
                  { value: "high", label: "High" },
                  { value: "urgent", label: "Urgent" },
                ],
              },
            ]}
            active={active()}
            onActiveChange={setActive}
          />
          <Show when={selected().size > 0}>
            <div class="flex items-center gap-2 text-sm text-fg-subtle" aria-live="polite">
              <span>{selected().size} selected</span>
              <Button size="sm">Assign</Button>
              <Button
                size="sm"
                variant="secondary-destructive"
                onClick={() => setSelected(new Set<string>())}
              >
                Delete
              </Button>
            </div>
          </Show>
        </div>
        <DataTable
          label="Tasks"
          columns={taskColumns}
          rows={rows()}
          rowId={(task) => task.id}
          rowLabel={(task) => `${task.key} ${task.title}`}
          sort={sort()}
          onSortChange={setSort}
          selected={selected()}
          onSelectedChange={setSelected}
          rowMenu={menu}
          phone="stack"
          empty={
            <EmptyState
              size="sm"
              class="m-4 border-0"
              title="No tasks match"
              description="Clear a filter or search for something else."
              actions={
                <Button
                  onClick={() => {
                    setActive({})
                    setSearch("")
                    setView("all")
                  }}
                >
                  Clear filters
                </Button>
              }
            />
          }
        />
      </LayerCard>
    </div>
  )
}
