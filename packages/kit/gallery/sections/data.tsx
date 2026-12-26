import Ellipsis from "lucide-solid/icons/ellipsis"
import Pencil from "lucide-solid/icons/pencil"
import Trash from "lucide-solid/icons/trash"
import { createMemo, createSignal } from "solid-js"
import { Avatar } from "../../src/avatar.tsx"
import { Badge } from "../../src/badge.tsx"
import { Button, IconButton } from "../../src/button.tsx"
import { Card, LayerCard } from "../../src/card.tsx"
import { Switch } from "../../src/choice.tsx"
import { EmptyState } from "../../src/empty.tsx"
import { Input } from "../../src/field.tsx"
import { FilterBar, type ActiveFilters } from "../../src/filter-bar.tsx"
import type { MenuEntry } from "../../src/menu.tsx"
import { ResizablePanes } from "../../src/resizable.tsx"
import { DefinitionList, SettingsRow, SettingsSection } from "../../src/settings.tsx"
import { DataTable, type Column, type Sort } from "../../src/table.tsx"
import { VirtualList } from "../../src/virtual-list.tsx"
import { personName, statusLabel, statuses, tasks, type Task } from "../data.ts"
import { GalleryPage, Specimen, State } from "../specimen.tsx"

const tones = {
  todo: "neutral",
  "in-progress": "info",
  review: "warning",
  blocked: "danger",
  done: "success",
} as const

export const taskColumns: ReadonlyArray<Column<Task>> = [
  {
    id: "title",
    header: "Task",
    sortable: true,
    cell: (task) => (
      <a
        href="#/object"
        class="flex min-w-0 flex-col rounded-sm hover:underline sm:flex-row sm:gap-2 pointer-coarse:min-h-11 pointer-coarse:justify-center"
      >
        <span class="shrink-0 font-mono text-sm font-normal text-fg-subtle">{task.key}</span>
        <span class="min-w-0">{task.title}</span>
      </a>
    ),
  },
  {
    id: "status",
    header: "Status",
    sortable: true,
    width: "w-32",
    cell: (task) => <Badge tone={tones[task.status]}>{statusLabel(task.status)}</Badge>,
  },
  {
    id: "assignee",
    header: "Assignee",
    width: "w-48",
    hideOnPhone: true,
    cell: (task) => (
      <span class="flex items-center gap-2 whitespace-nowrap">
        <Avatar name={personName(task.assignee)} size="xs" />
        {personName(task.assignee)}
      </span>
    ),
  },
  {
    id: "due",
    header: "Due",
    sortable: true,
    width: "w-28",
    cell: (task) => <span class="whitespace-nowrap tabular-nums">{task.due}</span>,
  },
  {
    id: "points",
    header: "Points",
    align: "end",
    width: "w-24",
    hideOnPhone: true,
    cell: (task) => task.points,
  },
]

export const sortTasks = (rows: ReadonlyArray<Task>, sort: Sort) => {
  const key = sort.column as keyof Task
  const sorted = rows.toSorted((a, b) =>
    String(a[key]).localeCompare(String(b[key]), undefined, { numeric: true }),
  )
  return sort.direction === "ascending" ? sorted : sorted.toReversed()
}

const menu = (task: Task): ReadonlyArray<MenuEntry> => [
  { label: "Edit", icon: Pencil, onSelect: () => {} },
  { type: "separator" },
  { label: `Delete ${task.key}`, icon: Trash, danger: true, onSelect: () => {} },
]

export const Data = () => {
  const [sort, setSort] = createSignal<Sort>({ column: "due", direction: "ascending" })
  const [selected, setSelected] = createSignal<Set<string>>(new Set(["3"]))
  const [search, setSearch] = createSignal("")
  const [active, setActive] = createSignal<ActiveFilters>({ status: ["in-progress", "review"] })
  const [view, setView] = createSignal("all")
  const [notify, setNotify] = createSignal(true)
  const rows = createMemo(() => sortTasks(tasks.slice(0, 6), sort()))
  const many = Array.from({ length: 5000 }, (_, index) => ({
    id: index,
    title: `Audit event ${index + 1}`,
    who: personName(["ana", "bruno", "chen", "dara"][index % 4] ?? "ana"),
  }))
  return (
    <GalleryPage
      title="Data"
      description="Tables, filters, definition lists, virtual lists, resizable panes and the surfaces that hold them."
    >
      <LayerCard title="Table: sortable, selectable, row menu" flush>
        <DataTable
          label="Tasks"
          columns={taskColumns}
          rows={rows()}
          rowId={(task) => task.id}
          rowLabel={(task) => task.key}
          sort={sort()}
          onSortChange={setSort}
          selected={selected()}
          onSelectedChange={setSelected}
          rowMenu={menu}
        />
      </LayerCard>
      <LayerCard title="Table: compact, stacked on phones" flush>
        <DataTable
          label="Tasks, compact"
          columns={taskColumns}
          rows={tasks.slice(6, 10)}
          rowId={(task) => task.id}
          rowLabel={(task) => task.key}
          compact
          phone="stack"
          rowMenu={menu}
        />
      </LayerCard>
      <div class="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <LayerCard title="Table: loading" flush>
          <DataTable
            label="Tasks loading"
            columns={taskColumns.slice(0, 3)}
            rows={undefined}
            rowId={(task) => task.id}
            rowLabel={(task) => task.key}
          />
        </LayerCard>
        <LayerCard title="Table: empty" flush>
          <DataTable
            label="Tasks, none"
            columns={taskColumns.slice(0, 3)}
            rows={[]}
            rowId={(task) => task.id}
            rowLabel={(task) => task.key}
            empty={
              <EmptyState
                size="sm"
                title="No tasks match"
                description="Clear a filter or search for something else."
                class="m-4 border-0"
              />
            }
          />
        </LayerCard>
      </div>
      <Specimen title="Filter bar" columns={1}>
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
              options: [
                { value: "ana", label: "Ana Ribeiro" },
                { value: "chen", label: "Chen Wei" },
              ],
            },
            {
              id: "priority",
              label: "Priority",
              options: [
                { value: "high", label: "High" },
                { value: "urgent", label: "Urgent" },
              ],
            },
          ]}
          active={active()}
          onActiveChange={setActive}
        />
      </Specimen>
      <div class="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <LayerCard title="Definition list">
          <DefinitionList
            items={[
              { term: "Key", value: <span class="font-mono">WEB</span> },
              { term: "Owner", value: "Ana Ribeiro" },
              { term: "Created", value: "2 February 2026" },
              { term: "Visibility", value: <Badge>Project members</Badge> },
              {
                term: "Repository",
                value: "github.com/northwind/website-with-a-rather-long-repository-name",
              },
            ]}
          />
        </LayerCard>
        <LayerCard title="Virtual list: 5,000 rows" flush>
          <VirtualList items={many} label="Audit events" class="h-72" estimate={45}>
            {(row) => (
              <div class="flex h-11.5 items-center gap-3 border-b border-hairline px-4 text-base">
                <span class="min-w-0 flex-1 truncate">{row.title}</span>
                <span class="shrink-0 text-sm text-fg-subtle">{row.who}</span>
              </div>
            )}
          </VirtualList>
        </LayerCard>
      </div>
      <LayerCard title="Resizable panes" flush>
        <ResizablePanes
          label="Channels"
          class="h-56"
          start={
            <ul class="flex flex-col gap-px p-2">
              <li class="rounded-md bg-tint px-2 py-1.5 text-sm font-medium"># general</li>
              <li class="px-2 py-1.5 text-sm font-medium"># design</li>
              <li class="px-2 py-1.5 text-sm font-medium"># releases</li>
            </ul>
          }
        >
          <p class="p-4 text-base text-fg-subtle">
            Drag the splitter, or focus it and use ← and →.
          </p>
        </ResizablePanes>
      </LayerCard>
      <Specimen title="Surfaces">
        <State label="Single card" stack>
          <Card class="flex items-center gap-3 p-3">
            <span class="min-w-0 flex-1">
              <span class="block text-base font-medium text-fg-strong">Calendar</span>
              <span class="block text-sm text-fg-subtle">Events, reminders, iCal</span>
            </span>
            <Button size="sm">Open</Button>
          </Card>
        </State>
        <State label="Interactive card" stack>
          <Card interactive class="p-3">
            <p class="text-base font-medium text-fg-strong">
              Move the pricing table to the new grid
            </p>
            <p class="mt-1 flex items-center gap-2 text-sm text-fg-subtle">
              <span class="font-mono">WEB-128</span>
              <Badge tone="info">In progress</Badge>
            </p>
          </Card>
        </State>
        <State label="Layered card with header action" stack>
          <LayerCard
            title="Usage"
            action={<IconButton label="Usage options" icon={Ellipsis} size="sm" />}
          >
            <p class="text-base">41.2 GB of 50 GB</p>
          </LayerCard>
        </State>
        <State label="Settings rows" wide stack>
          <SettingsSection
            title="Notifications"
            footer={
              <Button size="sm" variant="primary" class="ms-auto">
                Save
              </Button>
            }
          >
            <SettingsRow
              label="Email notifications"
              description="Mentions and assignments, at most one email an hour."
              labelId="notify-label"
            >
              <Switch
                label="Email notifications"
                hideLabel
                checked={notify()}
                onChange={setNotify}
              />
            </SettingsRow>
            <SettingsRow
              label="Reply-to address"
              description="Replies to notification emails go here."
              for="reply-to"
            >
              <Input id="reply-to" value="team@northwind.dev" class="sm:w-64" />
            </SettingsRow>
          </SettingsSection>
        </State>
      </Specimen>
    </GalleryPage>
  )
}
