import Download from "lucide-solid/icons/download"
import Bell from "lucide-solid/icons/bell"
import Columns3 from "lucide-solid/icons/columns-3"
import File from "lucide-solid/icons/file-text"
import Folder from "lucide-solid/icons/folder"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import House from "lucide-solid/icons/house"
import Inbox from "lucide-solid/icons/inbox"
import MessagesSquare from "lucide-solid/icons/messages-square"
import NotebookText from "lucide-solid/icons/notebook-text"
import Plus from "lucide-solid/icons/plus"
import Search from "lucide-solid/icons/search"
import Settings from "lucide-solid/icons/settings"
import ShieldCheck from "lucide-solid/icons/shield-check"
import Store from "lucide-solid/icons/store"
import Users from "lucide-solid/icons/users"
import { createSignal, Show } from "solid-js"
import { Button, IconButton } from "../../src/button.tsx"
import { CommandPalette } from "../../src/command.tsx"
import { Breadcrumbs, PageHeader } from "../../src/page.tsx"
import { Pagination } from "../../src/pagination.tsx"
import {
  Sidebar,
  SidebarBack,
  SidebarCollapse,
  SidebarContent,
  SidebarGroup,
  SidebarItem,
  SidebarSearch,
  SidebarSeparator,
  SidebarSubItem,
  SidebarViews,
} from "../../src/sidebar.tsx"
import { Tabs } from "../../src/tabs.tsx"
import { Tree, type TreeMove, type TreeNode } from "../../src/tree.tsx"
import { GalleryPage, Specimen, State } from "../specimen.tsx"

const vault: ReadonlyArray<TreeNode> = [
  {
    id: "handbook",
    label: "Handbook",
    icon: Folder,
    children: [
      { id: "onboarding", label: "Onboarding", icon: File },
      { id: "on-call", label: "On-call rotation", icon: File },
      {
        id: "policies",
        label: "Policies",
        icon: Folder,
        children: [{ id: "leave", label: "Leave and holidays", icon: File }],
      },
    ],
  },
  {
    id: "projects",
    label: "Projects",
    icon: Folder,
    children: [{ id: "relaunch", label: "Website relaunch", icon: File }],
  },
  { id: "daily", label: "Daily notes", icon: Folder, children: [] },
  { id: "readme", label: "Read me first", icon: File },
]

/** Moves a node in a tree, returning the new tree. */
const moveNode = (nodes: ReadonlyArray<TreeNode>, move: TreeMove): ReadonlyArray<TreeNode> => {
  let moving: TreeNode | undefined
  const without = (list: ReadonlyArray<TreeNode>): Array<TreeNode> =>
    list.flatMap((node) => {
      if (node.id === move.id) {
        moving = node
        return []
      }
      return [node.children ? { ...node, children: without(node.children) } : node]
    })
  const pruned = without(nodes)
  if (moving === undefined) return nodes
  const node = moving
  const insert = (list: ReadonlyArray<TreeNode>, parent: string | null): Array<TreeNode> => {
    const next = list.map((child) =>
      child.children ? { ...child, children: insert(child.children, child.id) } : child,
    )
    if (parent === move.parent) next.splice(move.index, 0, node)
    return next
  }
  return insert(pruned, null)
}

const SidebarPreview = (props: { collapsed?: boolean }) => {
  const [view, setView] = createSignal<"main" | "admin">("main")
  const [direction, setDirection] = createSignal<"forward" | "back">("forward")
  const [open, setOpen] = createSignal(true)
  const go = (next: "main" | "admin") => {
    setDirection(next === "admin" ? "forward" : "back")
    setView(next)
  }
  return (
    <div class="flex h-150 w-full overflow-hidden rounded-lg ring-1 ring-line">
      <Sidebar
        label={props.collapsed ? "Sidebar rail" : "Sidebar"}
        collapsed={props.collapsed === true}
        onCollapsedChange={() => {}}
        mobileOpen={false}
        onMobileOpenChange={() => {}}
        header={
          <span class="flex min-w-0 items-center gap-2 px-1 text-base font-semibold text-fg-strong">
            <span
              class="flex size-6 shrink-0 items-center justify-center rounded-md bg-checked text-xs text-checked-fg"
              aria-hidden="true"
            >
              N
            </span>
            <Show when={!props.collapsed}>
              <span class="truncate">Northwind</span>
            </Show>
          </span>
        }
        footer={<SidebarCollapse />}
      >
        <SidebarSearch label="Quick search…" shortcut="⌘K" onClick={() => {}} />
        <SidebarViews view={view()} direction={direction()}>
          <SidebarContent>
            <Show
              when={view() === "main"}
              fallback={
                <>
                  <SidebarBack label="Admin" onClick={() => go("main")} />
                  <SidebarGroup label="People" first>
                    <SidebarItem label="Members" icon={Users} href="#/navigation" current />
                    <SidebarItem label="Teams" icon={Users} href="#/navigation" />
                  </SidebarGroup>
                  <SidebarGroup label="Security">
                    <SidebarItem label="Access" icon={ShieldCheck} href="#/navigation" />
                    <SidebarItem label="Audit log" icon={NotebookText} href="#/navigation" />
                  </SidebarGroup>
                </>
              }
            >
              <SidebarGroup first>
                <SidebarItem label="Home" icon={House} href="#/navigation" />
                <SidebarItem label="Inbox" icon={Inbox} href="#/navigation" badge={3} />
              </SidebarGroup>
              <SidebarGroup label="Work">
                <SidebarItem label="Chat" icon={MessagesSquare} href="#/navigation" />
                <SidebarItem label="Board" icon={Columns3} open={open()} onOpenChange={setOpen}>
                  <SidebarSubItem label="Website" href="#/navigation" current />
                  <SidebarSubItem label="Platform" href="#/navigation" />
                  <SidebarSubItem label="Growth" href="#/navigation" />
                </SidebarItem>
                <SidebarItem
                  label="Projects"
                  icon={FolderKanban}
                  href="#/navigation"
                  badge="New"
                  badgeDashed
                />
              </SidebarGroup>
              <SidebarSeparator />
              <SidebarGroup first>
                <SidebarItem label="Component store" icon={Store} href="#/navigation" />
                <SidebarItem label="Admin" icon={Settings} onClick={() => go("admin")} />
              </SidebarGroup>
            </Show>
          </SidebarContent>
        </SidebarViews>
      </Sidebar>
      <div class="min-w-0 flex-1 bg-surface" />
    </div>
  )
}

export const NavigationSection = () => {
  const [tab, setTab] = createSignal("overview")
  const [view, setView] = createSignal("board")
  const [page, setPage] = createSignal(3)
  const [starred, setStarred] = createSignal(true)
  const [nodes, setNodes] = createSignal(vault)
  const [expanded, setExpanded] = createSignal(new Set(["handbook"]))
  const [selected, setSelected] = createSignal("onboarding")
  const [palette, setPalette] = createSignal(false)
  const [query, setQuery] = createSignal("")
  return (
    <GalleryPage
      title="Navigation"
      description="Tabs, breadcrumbs with a switcher, pagination, the tree, the sidebar and the command palette."
    >
      <Specimen title="Tabs">
        <State label="Underline, inside a page" wide stack>
          <Tabs
            label="Project sections"
            value={tab()}
            onChange={setTab}
            items={[
              { value: "overview", label: "Overview" },
              { value: "activity", label: "Activity", count: 24 },
              { value: "files", label: "Files", count: 7 },
              { value: "settings", label: "Settings" },
              { value: "archived", label: "Archived", disabled: true },
            ]}
          />
        </State>
        <State label="Segmented with actions, object page" wide stack>
          <Tabs
            variant="segmented"
            label="Board views"
            value={view()}
            onChange={setView}
            items={[
              { value: "board", label: "Board" },
              { value: "list", label: "List" },
              { value: "settings", label: "Settings" },
            ]}
            end={
              <Button variant="primary" icon={Plus}>
                New task
              </Button>
            }
          />
        </State>
      </Specimen>
      <Specimen title="Breadcrumbs and page header">
        <State label="Directory page: type only" wide>
          <Breadcrumbs
            label="Directory example"
            type={{ label: "Projects", href: "#/navigation", icon: FolderKanban }}
          />
        </State>
        <State label="Object: switcher and star" wide>
          <Breadcrumbs
            label="Object example"
            type={{ label: "Board", href: "#/navigation", icon: Columns3 }}
            object="WEB Website relaunch"
            siblings={[
              { id: "web", label: "WEB Website relaunch", href: "#/navigation" },
              { id: "api", label: "API Platform", href: "#/navigation" },
              { id: "gro", label: "GRO Growth experiments", href: "#/navigation" },
            ]}
            starred={starred()}
            onStarredChange={setStarred}
            starLabel="Star this board"
          />
        </State>
        <State label="Directory header" wide stack>
          <PageHeader
            icon={Users}
            title="Members"
            description="People with access to the Northwind workspace."
            actions={
              <>
                <Button size="lg" icon={Download} collapse>
                  Export
                </Button>
                <Button size="lg" variant="primary" icon={Plus} collapse>
                  Invite people
                </Button>
              </>
            }
          />
        </State>
      </Specimen>
      <Specimen title="Pagination">
        <State label="Middle page" wide stack>
          <Pagination page={page()} pageCount={13} onPageChange={setPage} shown={25} total={312} />
        </State>
      </Specimen>
      <Specimen title="Tree" note="Arrows, type-ahead; drag or Alt+arrows to move">
        <State label="Vault" stack>
          <Tree
            label="Vault"
            nodes={nodes()}
            expanded={expanded()}
            onExpandedChange={setExpanded}
            selected={selected()}
            onSelect={setSelected}
            onMove={(move) => setNodes(moveNode(nodes(), move))}
          />
        </State>
      </Specimen>
      <Specimen
        title="Sidebar"
        columns={2}
        note="Groups, nesting with a guide, badges, sliding views, rail, footer"
      >
        <State label="Below 768 px" only="phone">
          <p class="text-base text-fg-subtle">
            The sidebar becomes a drawer: open it with the menu button in the top bar.
          </p>
        </State>
        <State label="Expanded (Admin slides in)" stack only="desktop">
          <SidebarPreview />
        </State>
        <State label="Rail: peeks open on hover or focus" stack only="desktop">
          <SidebarPreview collapsed />
        </State>
      </Specimen>
      <Specimen title="Command palette">
        <State label="Opens with ⌘K anywhere in the gallery" wide>
          <Button icon={Search} onClick={() => setPalette(true)}>
            Open the palette
          </Button>
          <IconButton label="Notifications" icon={Bell} variant="secondary" />
        </State>
      </Specimen>
      <CommandPalette
        open={palette()}
        onOpenChange={setPalette}
        label="Search"
        placeholder="Search or jump to…"
        query={query()}
        onQueryChange={setQuery}
        groups={[
          {
            label: "Recent",
            items: [
              {
                id: "r1",
                label: "Website relaunch",
                hint: "Board",
                icon: Columns3,
                onSelect: () => {},
              },
              {
                id: "r2",
                label: "On-call rotation",
                hint: "Docs / Handbook",
                icon: File,
                onSelect: () => {},
              },
            ],
          },
          {
            label: "Actions",
            items: [
              { id: "a1", label: "Create task", icon: Plus, shortcut: "C", onSelect: () => {} },
              { id: "a2", label: "Invite people", icon: Users, onSelect: () => {} },
              {
                id: "a3",
                label: "Open settings",
                icon: Settings,
                shortcut: "G S",
                onSelect: () => {},
              },
            ],
          },
        ]}
      />
    </GalleryPage>
  )
}
