import type { Me } from "@audit/domain/identity/schema"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { SearchHit } from "@audit/domain/search/schema"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { cx, iconButton, navRow } from "@audit/kit/recipes.ts"
import {
  SidebarBack,
  SidebarContent,
  SidebarGroup,
  SidebarItem,
  SidebarSearch,
  SidebarViews,
  useSidebar,
} from "@audit/kit/sidebar"
import {
  entryPath,
  isEntryActive,
  navEntriesFor,
  navGroupLabel,
  VIEW_GROUPS,
  type NavAccess,
  type NavEntry,
  type NavView,
} from "@audit/web-core/navigation"
import { openCommandPalette } from "@audit/web-core/palette/store"
import { modKey } from "@audit/web-core/platform"
import { notificationUnreadCountQuery } from "@audit/web-core/queries"
import { pinnedProjects, setPinned } from "@audit/web-core/sidebar"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down"
import Pin from "lucide-solid/icons/pin"
import PinOff from "lucide-solid/icons/pin-off"
import { createMemo, For, from, Show, type Accessor, type JSX } from "solid-js"
import { fromStore } from "../lib/reactive.ts"
import { navIcon } from "./nav.ts"

/** The workspace's mark: our own glyph, tinted with the workspace accent. */
export const WorkspaceMark = (props: { class?: string }) => (
  <svg viewBox="0 0 64 64" aria-hidden="true" class={cx("shrink-0", props.class)}>
    <rect width="64" height="64" rx="14" class="fill-accent" />
    <path
      d="M18 40c0-9 6-16 14-16s14 7 14 16"
      fill="none"
      stroke="white"
      stroke-width="6"
      stroke-linecap="round"
    />
  </svg>
)

/** The sidebar header: the workspace's mark and name, opening the workspace menu. */
export const WorkspaceMenu = (props: { name: string; entries: ReadonlyArray<MenuEntry> }) => {
  const sidebar = useSidebar()
  return (
    <Menu
      entries={props.entries}
      trigger={(trigger) => (
        <button
          {...trigger}
          type="button"
          class="flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 text-start hover:bg-tint pointer-coarse:min-h-11"
          aria-label={t`Workspace menu: ${props.name}`}
        >
          <WorkspaceMark class="size-6" />
          <Show when={sidebar.wide()}>
            <span class="min-w-0 flex-1 truncate text-base font-semibold text-fg-strong">
              {props.name}
            </span>
            <ChevronsUpDown size={14} aria-hidden="true" class="shrink-0 text-fg-subtle" />
          </Show>
        </button>
      )}
    />
  )
}

/** The count an entry shows: the inbox's unread, or what an installed component keeps. */
const EntryBadge = (props: { entry: NavEntry; children: (count: number) => JSX.Element }) => {
  const unread = useQuery(() => ({
    ...notificationUnreadCountQuery,
    enabled: props.entry.badge === "inbox",
  }))
  const live = props.entry.liveBadge
  const liveCount =
    live === undefined
      ? () => 0
      : from<number>((set) => {
          set(live.count())
          return live.subscribe(() => set(live.count()))
        })
  return props.children(props.entry.badge === "inbox" ? (unread.data ?? 0) : (liveCount() ?? 0))
}

/** The rows of one view, group by group, as the navigation registry lists them. */
const EntryGroups = (props: {
  view: NavView
  entries: Accessor<ReadonlyArray<NavEntry>>
  pathname: string
  projectKey: string | undefined
  /** Rendered after the group of that name (pins and recents after the workspace group). */
  after?: Partial<Record<string, JSX.Element>>
}) => (
  <For each={VIEW_GROUPS[props.view]}>
    {(group, index) => {
      const rows = () => props.entries().filter((entry) => entry.group === group)
      return (
        <>
          <Show when={rows().length > 0}>
            <SidebarGroup label={navGroupLabel(group)} first={index() === 0}>
              <For each={rows()}>
                {(entry) => (
                  <EntryBadge entry={entry}>
                    {(count) => (
                      <SidebarItem
                        label={entry.label()}
                        icon={navIcon(entry.icon)}
                        href={entryPath(entry, props.projectKey)}
                        current={isEntryActive(entry, props.pathname, props.projectKey)}
                        badge={count > 0 ? count : undefined}
                      />
                    )}
                  </EntryBadge>
                )}
              </For>
            </SidebarGroup>
          </Show>
          {props.after?.[group]}
        </>
      )
    }}
  </For>
)

/** A two-line row: the item, then where it lives, muted; a pin control on hover. */
const ItemRow = (props: {
  href: string
  title: string
  area: string
  current: boolean
  pin?: { pinned: boolean; toggle: () => void }
}) => (
  <li class="group/item relative">
    <a
      href={props.href}
      class={cx(navRow, "h-auto min-h-11 flex-col items-start justify-center gap-0 py-1.5 pe-9")}
      aria-current={props.current ? "page" : undefined}
    >
      <span class="w-full truncate">{props.title}</span>
      <span class="w-full truncate text-xs font-normal text-fg-subtle">{props.area}</span>
    </a>
    <Show when={props.pin}>
      {(pin) => (
        <button
          type="button"
          class={cx(
            iconButton("ghost", "xs"),
            "absolute end-2 top-1/2 -translate-y-1/2 opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
          )}
          aria-label={pin().pinned ? t`Unpin ${props.title}` : t`Pin ${props.title}`}
          onClick={() => pin().toggle()}
        >
          {pin().pinned ? (
            <PinOff size={12} aria-hidden="true" />
          ) : (
            <Pin size={12} aria-hidden="true" />
          )}
        </button>
      )}
    </Show>
  </li>
)

/** Pinned projects and recently opened items, in the expanded sidebar only. */
const PinsAndRecents = (props: {
  projects: Accessor<ReadonlyArray<ProjectSummary>>
  recents: Accessor<ReadonlyArray<SearchHit>>
  pathname: string
}) => {
  const sidebar = useSidebar()
  const pinned = fromStore(pinnedProjects)
  const pinnedRows = createMemo(() =>
    pinned().flatMap((id) => props.projects().filter((project) => project.id === id)),
  )
  const recentRows = createMemo(() =>
    props
      .recents()
      .filter((hit) => !pinned().includes(hit.entityId))
      .slice(0, 5),
  )
  const projectOf = (hit: SearchHit) =>
    props.projects().find((project) => project.id === hit.projectId)
  return (
    <Show when={sidebar.wide()}>
      <Show when={pinnedRows().length > 0}>
        <SidebarGroup label={t`Pinned`}>
          <For each={pinnedRows()}>
            {(project) => (
              <ItemRow
                href={`/p/${project.key}/board`}
                title={project.name}
                area={t`Project · ${project.key}`}
                current={props.pathname.startsWith(`/p/${project.key}/`)}
                pin={{ pinned: true, toggle: () => setPinned(project.id, false) }}
              />
            )}
          </For>
        </SidebarGroup>
      </Show>
      <Show when={recentRows().length > 0}>
        <SidebarGroup label={t`Recent`}>
          <For each={recentRows()}>
            {(hit) => (
              <ItemRow
                href={hit.url}
                title={hit.title}
                area={
                  hit.type === "project"
                    ? t`Project`
                    : hit.type === "task"
                      ? t`Task · ${projectOf(hit)?.key ?? ""}`
                      : (projectOf(hit)?.name ?? "")
                }
                current={props.pathname === hit.url}
                pin={
                  hit.type === "project"
                    ? { pinned: false, toggle: () => setPinned(hit.entityId, true) }
                    : undefined
                }
              />
            )}
          </For>
        </SidebarGroup>
      </Show>
    </Show>
  )
}

export interface SidebarNavProps {
  readonly me: Me
  readonly pathname: string
  readonly view: NavView
  readonly direction: "forward" | "back"
  readonly projectKey: string | undefined
  readonly project: ProjectSummary | undefined
  readonly access: NavAccess
  /** Registry entries that have a page in this interface. */
  readonly entries: Accessor<ReadonlyArray<NavEntry>>
  readonly projects: Accessor<ReadonlyArray<ProjectSummary>>
  readonly recents: Accessor<ReadonlyArray<SearchHit>>
  readonly backHref: string
}

/**
 * The sidebar's views: the workspace (its places, pins and recents) or, inside a project, the
 * project's own views with Back. Entering a project slides its view in.
 */
export const SidebarNav = (props: SidebarNavProps) => {
  const visible = (view: NavView) => navEntriesFor(props.entries(), "sidebar", props.access, view)
  const workspaceEntries = createMemo(() => visible("workspace"))
  const projectEntries = createMemo(() => visible("project"))
  return (
    <>
      <SidebarSearch
        label={t`Quick search…`}
        shortcut={`${modKey()} K`}
        onClick={openCommandPalette}
      />
      <SidebarViews
        view={props.view === "project" ? `project:${props.projectKey ?? ""}` : props.view}
        direction={props.direction}
      >
        <Show
          when={props.view === "project"}
          fallback={
            <nav aria-label={t`Workspace`} class="flex min-h-0 flex-1 flex-col">
              <SidebarContent>
                <EntryGroups
                  view="workspace"
                  entries={workspaceEntries}
                  pathname={props.pathname}
                  projectKey={undefined}
                  after={{
                    workspace: (
                      <PinsAndRecents
                        projects={props.projects}
                        recents={props.recents}
                        pathname={props.pathname}
                      />
                    ),
                  }}
                />
              </SidebarContent>
            </nav>
          }
        >
          <nav aria-label={t`Project views`} class="flex min-h-0 flex-1 flex-col">
            <SidebarContent>
              <SidebarBack label={t`Workspace`} href={props.backHref} />
              <ProjectHeading project={props.project} projectKey={props.projectKey} />
              <EntryGroups
                view="project"
                entries={projectEntries}
                pathname={props.pathname}
                projectKey={props.projectKey}
              />
            </SidebarContent>
          </nav>
        </Show>
      </SidebarViews>
    </>
  )
}

/** The project the view belongs to: its key and name, above its views. */
const ProjectHeading = (props: {
  project: ProjectSummary | undefined
  projectKey: string | undefined
}) => {
  const sidebar = useSidebar()
  return (
    <Show when={sidebar.wide()}>
      <div class="flex min-w-0 items-center gap-2 px-3 pt-1 pb-1">
        <span class="shrink-0 rounded-md bg-tint px-1.5 font-mono text-xs leading-5 font-medium text-fg-subtle">
          {props.projectKey}
        </span>
        <span class="min-w-0 truncate text-base font-semibold text-fg-strong">
          {props.project?.name ?? ""}
        </span>
      </div>
    </Show>
  )
}
