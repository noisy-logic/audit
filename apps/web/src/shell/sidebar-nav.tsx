import type { Me } from "@audit/domain/identity/schema"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { SearchHit } from "@audit/domain/search/schema"
import type { Icon } from "@audit/kit/button"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { cx, navRow } from "@audit/kit/recipes.ts"
import {
  SidebarBack,
  SidebarContent,
  SidebarGroup,
  SidebarItem,
  SidebarSearch,
  SidebarSubItem,
  SidebarViews,
  useSidebar,
} from "@audit/kit/sidebar"
import {
  entryPath,
  isEntryActive,
  navEntriesFor,
  navGroupLabel,
  projectSlugFromPath,
  VIEW_GROUPS,
  type NavAccess,
  type NavEntry,
  type NavView,
} from "@audit/web-core/navigation"
import { openCommandPalette } from "@audit/web-core/palette/store"
import { modKey } from "@audit/web-core/platform"
import { pinnedProjects } from "@audit/web-core/sidebar"
import { sharesName } from "@audit/web-core/projects/names"
import { t } from "@lingui/core/macro"
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down"
import {
  createMemo,
  createSignal,
  For,
  Match,
  Show,
  Switch,
  type Accessor,
  type JSX,
} from "solid-js"
import { fromStore } from "../lib/reactive.ts"
import { badgeLabel, badgeText, EntryBadge } from "./entry-badge.tsx"
import { navIcon } from "./nav.ts"
import { WorkspaceMark } from "./workspace-mark.tsx"

/** The sidebar header: the workspace's mark and name, opening the workspace menu. */
export const WorkspaceMenu = (props: {
  name: string
  logoFileId: string | undefined
  entries: ReadonlyArray<MenuEntry>
}) => {
  const sidebar = useSidebar()
  return (
    <Menu
      entries={props.entries}
      matchTriggerWidth
      trigger={(trigger) => (
        <button
          {...trigger}
          type="button"
          class="flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 text-start hover:bg-tint pointer-coarse:min-h-11"
          aria-label={t`Workspace menu: ${props.name}`}
        >
          <WorkspaceMark class="size-6" logoFileId={props.logoFileId} />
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

/** The rows of one view, group by group, as the navigation registry lists them. */
const EntryGroups = (props: {
  view: NavView
  entries: Accessor<ReadonlyArray<NavEntry>>
  pathname: string
  projectSlug: string | undefined
  /** Rendered after the group of that name (recents after the workspace group). */
  after?: Partial<Record<string, JSX.Element>>
  /** Sub-rows under an entry, by entry id (the projects under Projects). */
  nested?: Partial<Record<string, () => JSX.Element>>
}) => (
  <For each={VIEW_GROUPS[props.view]}>
    {(group, index) => {
      const rows = () => props.entries().filter((entry) => entry.group === group)
      return (
        <>
          <Show when={rows().length > 0}>
            {/* A project's own view is titled by the project above it, not by a group name. */}
            <SidebarGroup
              label={props.view === "project" ? undefined : navGroupLabel(group)}
              first={index() === 0}
            >
              <For each={rows()}>
                {(entry) => (
                  <EntryBadge entry={entry}>
                    {(count) => (
                      <Show
                        when={props.nested?.[entry.id]}
                        fallback={
                          <SidebarItem
                            label={entry.label()}
                            icon={navIcon(entry.icon)}
                            href={entryPath(entry, props.projectSlug)}
                            current={isEntryActive(entry, props.pathname, props.projectSlug)}
                            badge={count() > 0 ? badgeText(count()) : undefined}
                            badgeLabel={badgeLabel(count())}
                          />
                        }
                      >
                        {(rows) => (
                          <NestedItem
                            label={entry.label()}
                            href={entryPath(entry, props.projectSlug)}
                            icon={navIcon(entry.icon)}
                            current={isEntryActive(entry, props.pathname, props.projectSlug)}
                          >
                            {rows()()}
                          </NestedItem>
                        )}
                      </Show>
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

/** A two-line row: the item, then where it lives, muted. */
const ItemRow = (props: { href: string; title: string; area: string; current: boolean }) => (
  <li>
    <a
      href={props.href}
      class={cx(navRow, "h-auto min-h-11 flex-col items-start justify-center gap-0 py-1.5")}
      aria-current={props.current ? "page" : undefined}
    >
      <span class="w-full truncate">{props.title}</span>
      <span class="w-full truncate text-xs font-normal text-fg-subtle">{props.area}</span>
    </a>
  </li>
)

/** How many projects the sidebar lists under Projects; the rest are one click away. */
const SHOWN_PROJECTS = 8

/** An entry with sub-rows: its link, and a chevron that shows or hides them, remembered here. */
const NestedItem = (props: {
  label: string
  href: string
  icon: Icon
  current: boolean
  children: JSX.Element
}) => {
  const key = `audit.sidebar.open.${props.href}`
  const [open, setOpen] = createSignal(localStorage.getItem(key) !== "false")
  return (
    <SidebarItem
      label={props.label}
      href={props.href}
      icon={props.icon}
      current={props.current}
      open={open()}
      onOpenChange={(next) => {
        setOpen(next)
        localStorage.setItem(key, String(next))
      }}
    >
      {props.children}
    </SidebarItem>
  )
}

/** The projects under Projects: pinned ones first, then the rest, and the full list. */
const ProjectRows = (props: {
  projects: Accessor<ReadonlyArray<ProjectSummary>>
  pathname: string
}) => {
  const pinned = fromStore(pinnedProjects)
  const ordered = createMemo(() => {
    const active = props.projects().filter((project) => project.status === "active")
    const first = pinned().flatMap((id) => active.filter((project) => project.id === id))
    return [...first, ...active.filter((project) => !pinned().includes(project.id))]
  })
  const shared = createMemo(() => sharesName(ordered().slice(0, SHOWN_PROJECTS)))
  return (
    <>
      <For each={ordered().slice(0, SHOWN_PROJECTS)}>
        {(project) => (
          <SidebarSubItem
            label={project.name!}
            hint={shared()(project) ? `/p/${project.slug!}` : undefined}
            href={`/p/${project.slug!}/board`}
            current={projectSlugFromPath(props.pathname) === project.slug}
          />
        )}
      </For>
      {/* Projects itself is the full list; this row only says some are not shown above. */}
      <Show when={ordered().length > SHOWN_PROJECTS}>
        <SidebarSubItem label={t`All projects`} href="/projects" />
      </Show>
    </>
  )
}

/**
 * Recently opened items, in the expanded sidebar only: three, so Tags and Admin stay in view on a
 * short screen, and none on Home, which lists them itself.
 */
const Recents = (props: {
  projects: Accessor<ReadonlyArray<ProjectSummary>>
  recents: Accessor<ReadonlyArray<SearchHit>>
  pathname: string
}) => {
  const sidebar = useSidebar()
  const rows = createMemo(() =>
    props
      .recents()
      .filter((hit) => hit.type !== "project")
      .slice(0, 3),
  )
  const projectOf = (hit: SearchHit) =>
    props.projects().find((project) => project.id === hit.projectId)
  return (
    <Show when={sidebar.wide() && rows().length > 0 && props.pathname !== "/"}>
      <SidebarGroup label={t`Recent`}>
        <For each={rows()}>
          {(hit) => (
            <ItemRow
              href={hit.url}
              title={hit.title}
              area={
                hit.type === "task"
                  ? t`Task · ${projectOf(hit)?.name ?? ""}`
                  : (projectOf(hit)?.name ?? "")
              }
              current={props.pathname === hit.url}
            />
          )}
        </For>
      </SidebarGroup>
    </Show>
  )
}

export interface SidebarNavProps {
  readonly me: Me
  readonly pathname: string
  readonly view: NavView
  readonly direction: "forward" | "back"
  readonly projectSlug: string | undefined
  readonly project: ProjectSummary | undefined
  readonly access: NavAccess
  /** Registry entries that have a page in this interface. */
  readonly entries: Accessor<ReadonlyArray<NavEntry>>
  readonly projects: Accessor<ReadonlyArray<ProjectSummary>>
  readonly recents: Accessor<ReadonlyArray<SearchHit>>
  readonly backHref: string
}

/**
 * The sidebar's views: the workspace (its places, pins and recents) or, inside a project, the admin
 * console or the settings, the pages of that place with Back. Entering one slides its view in.
 */
export const SidebarNav = (props: SidebarNavProps) => {
  const visible = (view: NavView) => navEntriesFor(props.entries(), "sidebar", props.access, view)
  const workspaceEntries = createMemo(() => visible("workspace"))
  // The way back is named by the page it leads to, as the breadcrumb names it ("Projects").
  const backLabel = createMemo(() => {
    const path = props.backHref.split(/[?#]/)[0] ?? ""
    const entry = workspaceEntries().find((candidate) => isEntryActive(candidate, path, undefined))
    return entry === undefined ? t`Workspace` : entry.label()
  })
  /** One view beside the workspace's: the way back, what it is about, and its pages. */
  const inner = (view: NavView, label: string, heading: JSX.Element, end?: JSX.Element) => (
    <nav aria-label={label} class="flex min-h-0 flex-1 flex-col">
      <SidebarContent>
        <SidebarBack label={backLabel()} href={props.backHref} />
        {heading}
        <EntryGroups
          view={view}
          entries={() => visible(view)}
          pathname={props.pathname}
          projectSlug={view === "project" ? props.projectSlug : undefined}
        />
        {end}
      </SidebarContent>
    </nav>
  )
  return (
    <>
      <SidebarSearch
        label={t`Quick search…`}
        shortcut={`${modKey()} K`}
        onClick={openCommandPalette}
      />
      <SidebarViews
        view={props.view === "project" ? `project:${props.projectSlug ?? ""}` : props.view}
        direction={props.direction}
      >
        <Switch
          fallback={
            <nav aria-label={t`Workspace`} class="flex min-h-0 flex-1 flex-col">
              <SidebarContent>
                <EntryGroups
                  view="workspace"
                  entries={workspaceEntries}
                  pathname={props.pathname}
                  projectSlug={undefined}
                  nested={{
                    projects: () => (
                      <ProjectRows projects={props.projects} pathname={props.pathname} />
                    ),
                  }}
                  after={{
                    workspace: (
                      <Recents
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
          <Match when={props.view === "project"}>
            {inner(
              "project",
              t`Project views`,
              <ViewHeading title={props.project?.name ?? ""} />,
              <OtherProjects projects={props.projects} pathname={props.pathname} />,
            )}
          </Match>
          <Match when={props.view === "admin"}>
            {inner("admin", t`Admin`, <ViewHeading title={t`Admin`} />)}
          </Match>
          <Match when={props.view === "settings"}>
            {inner("settings", t`Settings`, <ViewHeading title={t`Settings`} />)}
          </Match>
        </Switch>
      </SidebarViews>
    </>
  )
}

/**
 * The phone drawer inside a project also lists the projects: there is no breadcrumb switcher
 * beside it, and the bottom bar already offers the project's views.
 */
const OtherProjects = (props: {
  projects: Accessor<ReadonlyArray<ProjectSummary>>
  pathname: string
}) => {
  const sidebar = useSidebar()
  return (
    <Show when={sidebar.mobile()}>
      <SidebarGroup label={t`Projects`}>
        <ProjectRows projects={props.projects} pathname={props.pathname} />
      </SidebarGroup>
    </Show>
  )
}

/** What the view is about, above its pages: the project's name, "Admin" or "Settings". */
const ViewHeading = (props: { title: string }) => {
  const sidebar = useSidebar()
  return (
    <Show when={sidebar.wide()}>
      <div class="flex min-w-0 items-center px-3 pt-1 pb-1">
        <span dir="auto" class="min-w-0 truncate text-base font-semibold text-fg-strong">
          {props.title}
        </span>
      </div>
    </Show>
  )
}
