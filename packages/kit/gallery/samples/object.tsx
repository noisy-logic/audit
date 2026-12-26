import ArrowRight from "lucide-solid/icons/arrow-right"
import Check from "lucide-solid/icons/check"
import Circle from "lucide-solid/icons/circle"
import Ellipsis from "lucide-solid/icons/ellipsis"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Plus from "lucide-solid/icons/plus"
import Share from "lucide-solid/icons/share-2"
import { createSignal, For } from "solid-js"
import { Avatar, AvatarGroup } from "../../src/avatar.tsx"
import { Badge } from "../../src/badge.tsx"
import { Button, IconButton } from "../../src/button.tsx"
import { LayerCard } from "../../src/card.tsx"
import { Menu } from "../../src/menu.tsx"
import { MetricGroup, MetricTile } from "../../src/metric.tsx"
import { Breadcrumbs } from "../../src/page.tsx"
import { cx } from "../../src/recipes.ts"
import { DefinitionList } from "../../src/settings.tsx"
import { DataTable } from "../../src/table.tsx"
import { Tabs } from "../../src/tabs.tsx"
import { people, personName, tasks } from "../data.ts"
import { taskColumns } from "../sections/data.tsx"

const activity = [
  { who: "chen", what: "moved WEB-128 to In progress", when: "12 min ago" },
  { who: "ana", what: "commented on WEB-133: “Dark variant needs the new grey”", when: "1 h ago" },
  { who: "bruno", what: "created WEB-131 Redirect the old /plans URLs", when: "3 h ago" },
  { who: "elif", what: "attached hero-dark-v3.png to WEB-133", when: "Yesterday" },
]

const steps = [
  { label: "Add a project description", done: true },
  { label: "Invite the design team", done: true },
  { label: "Connect the GitHub repository", done: false },
  { label: "Set a launch date", done: false },
]

/** The object's breadcrumb lives in the one top bar; on phones the page's primary action joins it. */
export const ObjectTopbar = () => {
  const [starred, setStarred] = createSignal(false)
  return (
    <div class="flex min-w-0 flex-1 items-center gap-2">
      <Breadcrumbs
        type={{ label: "Projects", href: "#/table", icon: FolderKanban }}
        object="WEB Website relaunch"
        siblings={[
          { id: "web", label: "WEB Website relaunch", href: "#/object" },
          { id: "api", label: "API Platform", href: "#/object" },
          { id: "sup", label: "SUP Support", href: "#/object" },
          { id: "gro", label: "GRO Growth experiments", href: "#/object" },
        ]}
        starred={starred()}
        onStarredChange={setStarred}
        starLabel="Star this project"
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

export const ObjectSample = () => {
  const [tab, setTab] = createSignal("overview")
  const website = tasks.filter((task) => task.project === "Website")
  return (
    <div class="flex min-h-full flex-col">
      <h1 class="sr-only">WEB Website relaunch</h1>
      <div class="border-b border-line px-6 py-3 lg:px-10">
        <Tabs
          variant="segmented"
          label="Project views"
          value={tab()}
          onChange={setTab}
          items={[
            { value: "overview", label: "Overview" },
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
      </div>
      <div class="grid w-full max-w-page grid-cols-1 gap-6 px-6 py-6 lg:px-10 lg:py-8 xl:grid-cols-[minmax(0,1fr)_var(--container-aside)]">
        <div class="flex min-w-0 flex-col gap-6">
          <LayerCard title="This sprint" flush action={<Badge tone="info">Ends in 6 days</Badge>}>
            <MetricGroup>
              <MetricTile
                label="Open tasks"
                value="23"
                delta={{ text: "5", direction: "down", good: true }}
                series={[30, 29, 28, 27, 26, 24, 23]}
                seriesLabel="Down from 30 to 23"
              />
              <MetricTile
                label="Closed this week"
                value="11"
                delta={{ text: "38%", direction: "up", good: true }}
                series={[1, 2, 1, 3, 2, 1, 1]}
                seriesLabel="Between 1 and 3 a day"
              />
              <MetricTile
                label="Blocked"
                value="2"
                delta={{ text: "1", direction: "up", good: false }}
                series={[0, 1, 1, 1, 2, 2, 2]}
                seriesLabel="Up from 0 to 2"
              />
              <MetricTile
                label="Cycle time"
                value="2.1"
                unit="days"
                series={[2.8, 2.6, 2.5, 2.4, 2.2, 2.1, 2.1]}
                seriesLabel="Down from 2.8 to 2.1 days"
              />
            </MetricGroup>
          </LayerCard>
          <LayerCard title="Open tasks" href="#/table" hrefLabel="All tasks of this project" flush>
            <DataTable
              label="Open tasks in Website relaunch"
              columns={taskColumns.filter((column) => column.id !== "points")}
              rows={website.filter((task) => task.status !== "done")}
              rowId={(task) => task.id}
              rowLabel={(task) => task.key}
              compact
              phone="stack"
            />
          </LayerCard>
          <LayerCard title="Activity" flush>
            <ul class="divide-y divide-hairline">
              <For each={activity}>
                {(entry) => (
                  <li class="flex items-start gap-3 px-4 py-3">
                    <Avatar name={personName(entry.who)} size="sm" />
                    <p class="min-w-0 flex-1 text-base text-fg">
                      <span class="font-medium text-fg-strong">{personName(entry.who)}</span>{" "}
                      {entry.what}
                    </p>
                    <span class="shrink-0 text-xs text-fg-subtle">{entry.when}</span>
                  </li>
                )}
              </For>
            </ul>
          </LayerCard>
        </div>
        <aside
          class="flex min-w-0 flex-col gap-6 xl:sticky xl:top-6 xl:self-start"
          aria-label="About this project"
        >
          <LayerCard
            title="Details"
            action={
              <Menu
                placement="bottom-end"
                entries={[
                  { label: "Edit details", onSelect: () => {} },
                  { label: "Archive project", onSelect: () => {} },
                ]}
                trigger={(trigger) => (
                  <IconButton
                    {...trigger}
                    label="Project options"
                    icon={Ellipsis}
                    size="sm"
                    tooltip={false}
                  />
                )}
              />
            }
          >
            <DefinitionList
              items={[
                {
                  term: "Status",
                  value: (
                    <Badge tone="success" dot>
                      On track
                    </Badge>
                  ),
                },
                { term: "Lead", value: "Ana Ribeiro" },
                { term: "Launch", value: "2 April 2026" },
                {
                  term: "Members",
                  value: <AvatarGroup people={people.slice(0, 6)} max={4} size="sm" />,
                },
                {
                  term: "Repository",
                  value: <span class="font-mono text-sm">northwind/website</span>,
                },
              ]}
            />
          </LayerCard>
          <LayerCard title="Next steps" flush>
            <ul class="divide-y divide-hairline">
              <For each={steps}>
                {(step) => (
                  <li>
                    <a
                      href="#/settings"
                      class="flex items-center gap-3 px-4 py-3 text-base hover:bg-tint"
                    >
                      {step.done ? (
                        <Check size={16} class="shrink-0 text-success" aria-label="Done" />
                      ) : (
                        <Circle size={16} class="shrink-0 text-fg-placeholder" aria-label="To do" />
                      )}
                      <span
                        class={cx(
                          "min-w-0 flex-1",
                          step.done ? "text-fg-subtle line-through" : "text-fg",
                        )}
                      >
                        {step.label}
                      </span>
                      <ArrowRight size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                    </a>
                  </li>
                )}
              </For>
            </ul>
          </LayerCard>
        </aside>
      </div>
    </div>
  )
}
