import Columns3 from "lucide-solid/icons/columns-3"
import Plus from "lucide-solid/icons/plus"
import Share from "lucide-solid/icons/share-2"
import { createSignal, For } from "solid-js"
import {
  Board,
  BoardCard,
  BoardColumn,
  DropIndicator,
  type BoardCardProps,
} from "../../src/board.tsx"
import { Button, IconButton } from "../../src/button.tsx"
import { FilterBar, type ActiveFilters } from "../../src/filter-bar.tsx"
import { Breadcrumbs } from "../../src/page.tsx"
import { Tabs } from "../../src/tabs.tsx"
import { people, statuses } from "../data.ts"

const who = (...ids: Array<string>) =>
  ids.map((id) => ({ name: people.find((person) => person.id === id)?.name ?? id }))

type Card = Omit<BoardCardProps, "href">

const columns: ReadonlyArray<{
  id: string
  title: string
  limit?: number
  cards: ReadonlyArray<Card>
}> = [
  {
    id: "todo",
    title: "To do",
    cards: [
      {
        taskKey: "WEB-131",
        title: "Redirect the old /plans URLs",
        priority: "medium",
        due: { text: "18 Mar" },
        people: who("bruno"),
        tags: [{ label: "SEO" }],
      },
      {
        taskKey: "WEB-139",
        title: "Plan cards: equal heights at every width",
        priority: "low",
        checklist: { done: 0, total: 4 },
        people: who("chen"),
      },
      {
        taskKey: "WEB-141",
        title: "Translate the FAQ into Spanish and Portuguese",
        priority: "low",
        comments: 2,
        people: who("dara", "greta"),
        tags: [{ label: "Copy", tone: "info" }],
      },
      {
        taskKey: "WEB-142",
        title: "Remove the legacy jQuery carousel",
        priority: "medium",
        due: { text: "21 Mar" },
      },
    ],
  },
  {
    id: "doing",
    title: "In progress",
    limit: 3,
    cards: [
      {
        taskKey: "WEB-128",
        title: "Move the pricing table to the new grid",
        priority: "high",
        due: { text: "14 Mar" },
        checklist: { done: 3, total: 5 },
        comments: 4,
        people: who("chen", "ana"),
        tags: [{ label: "Design", tone: "info" }],
        selected: true,
      },
      {
        taskKey: "WEB-137",
        title: "Lighthouse budget in CI for the marketing site",
        priority: "medium",
        due: { text: "19 Mar" },
        people: who("ana"),
      },
      {
        taskKey: "WEB-140",
        title: "Cookie banner: honour Global Privacy Control",
        priority: "urgent",
        due: { text: "12 Mar", overdue: true },
        comments: 7,
        people: who("hiro"),
        tags: [{ label: "Legal", tone: "warning" }],
      },
      {
        taskKey: "WEB-143",
        title: "Hero video: poster frame and captions",
        priority: "medium",
        checklist: { done: 1, total: 3 },
        people: who("elif", "chen"),
      },
    ],
  },
  {
    id: "review",
    title: "In review",
    cards: [
      {
        taskKey: "WEB-135",
        title: "Cookie banner copy in Spanish",
        priority: "low",
        due: { text: "15 Mar" },
        comments: 1,
        people: who("chen"),
      },
      {
        taskKey: "WEB-136",
        title: "Footer links audit",
        priority: "low",
        people: who("bruno"),
        dragging: true,
      },
    ],
  },
  { id: "blocked", title: "Blocked", cards: [] },
  {
    id: "done",
    title: "Done",
    cards: [
      {
        taskKey: "WEB-120",
        title: "New logo in the header",
        priority: "medium",
        people: who("elif"),
      },
    ],
  },
]

export const BoardTopbar = () => {
  const [starred, setStarred] = createSignal(true)
  return (
    <div class="flex min-w-0 flex-1 items-center gap-2">
      <Breadcrumbs
        type={{ label: "Board", href: "#/board", icon: Columns3 }}
        object="WEB Website relaunch"
        siblings={[
          { id: "web", label: "WEB Website relaunch", href: "#/board" },
          { id: "api", label: "API Platform", href: "#/board" },
        ]}
        starred={starred()}
        onStarredChange={setStarred}
        starLabel="Star this board"
      />
      <IconButton
        class="ms-auto md:hidden"
        variant="primary"
        label="New task"
        icon={Plus}
        tooltip={false}
      />
    </div>
  )
}

export const BoardSample = () => {
  const [view, setView] = createSignal("board")
  const [search, setSearch] = createSignal("")
  const [active, setActive] = createSignal<ActiveFilters>({ assignee: ["ana", "chen"] })
  const [collapsed, setCollapsed] = createSignal(new Set(["done"]))
  return (
    <div class="flex min-h-full flex-col">
      <h1 class="sr-only">WEB Website relaunch board</h1>
      <div class="flex flex-col gap-3 border-b border-line px-6 py-3 lg:px-10">
        <Tabs
          variant="segmented"
          label="Project views"
          value={view()}
          onChange={setView}
          items={[
            { value: "board", label: "Board" },
            { value: "list", label: "List" },
            { value: "settings", label: "Settings" },
          ]}
          end={
            <div class="flex gap-2 max-md:hidden">
              <Button icon={Share}>Share</Button>
              <Button variant="primary" icon={Plus}>
                New task
              </Button>
            </div>
          }
        />
        <FilterBar
          search={search()}
          onSearchChange={setSearch}
          searchLabel="Search this board"
          filters={[
            {
              id: "assignee",
              label: "Assignee",
              options: people.map((person) => ({
                value: person.id,
                label: person.name.split(" ")[0] ?? person.name,
              })),
            },
            { id: "status", label: "Status", options: statuses },
          ]}
          active={active()}
          onActiveChange={setActive}
          end={<span class="text-xs text-fg-subtle">Showing 11 of 14</span>}
        />
      </div>
      <Board label="Tasks by status" class="flex-1 px-6 py-4 lg:px-10">
        <For each={columns}>
          {(column) => (
            <BoardColumn
              title={column.title}
              count={column.cards.length}
              limit={column.limit}
              onAdd={() => {}}
              entries={[
                { label: "Rename", onSelect: () => {} },
                { label: "Set a limit", onSelect: () => {} },
                {
                  label: "Collapse",
                  onSelect: () => setCollapsed(new Set([...collapsed(), column.id])),
                },
              ]}
              collapsed={collapsed().has(column.id)}
              onCollapsedChange={(next) => {
                const set = new Set(collapsed())
                if (next) set.add(column.id)
                else set.delete(column.id)
                setCollapsed(set)
              }}
            >
              <For each={column.cards}>
                {(card, index) => (
                  <>
                    {column.id === "review" && index() === 1 ? <DropIndicator /> : null}
                    <BoardCard {...card} href="#/object" />
                  </>
                )}
              </For>
            </BoardColumn>
          )}
        </For>
      </Board>
    </div>
  )
}
