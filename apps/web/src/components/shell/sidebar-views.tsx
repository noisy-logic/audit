import { useLingui, Trans } from "@lingui/react/macro"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useRouterState } from "@tanstack/react-router"
import type { Me } from "@audit/domain/identity/schema"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { isWorkspaceAdmin } from "@audit/domain/roles"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@audit/ui/collapsible.tsx"
import { Menu, MenuContent, MenuLinkItem, MenuSeparator, MenuTrigger } from "@audit/ui/menu.tsx"
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuLabel,
} from "@audit/ui/sidebar.tsx"
import {
  ArrowLeft,
  ChevronRight,
  ChevronsUpDown,
  FileText,
  FolderKanban,
  MessagesSquare,
  Pin,
  PinOff,
  Plus,
} from "lucide-react"
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { EntityActionsButton, EntityContextMenu } from "../actions/entity-menu.tsx"
import { useReducedMotion } from "../board/hooks.ts"
import { useChatUnreadTotal } from "../chat/chat-nav.tsx"
import { useInboxUnreadCount } from "../inbox/nav-link.tsx"
import { ProjectCreateDialog } from "../project-create-dialog.tsx"
import { projectsQuery } from "@audit/web-core/queries"
import { useHitTitle } from "../chat/hit-title.ts"
import { quickFindQuery, RECENT_DEBOUNCE_MS, searchKeys } from "@audit/web-core/search"
import {
  entryPath,
  isEntryActive,
  type NavAccess,
  type NavBadge,
  type NavEntry,
  type NavGroup,
  navEntriesFor,
  navGroupLabel,
  type NavView,
  projectKeyFromPath,
  sidebarViewFor,
  VIEW_GROUPS,
} from "@audit/web-core/navigation"
import {
  rememberWorkspacePath,
  setProjectPinned,
  setRecentsOpen,
  usePinnedProjects,
  useRecentsOpen,
  workspaceBackPath,
} from "./sidebar-storage.ts"
import { NavIcon, useLiveBadge, useNavigationEntries } from "./navigation.tsx"

/** Projects listed before "View all projects" takes over. */
const SIDEBAR_PROJECT_LIMIT = 8
/** Recent items listed. */
const RECENTS_LIMIT = 5
/** A view change this soon after a press inside the sidebar counts as opened from it. */
const INTERACTION_WINDOW_MS = 2000
/** Longest the slide may take before the old view is dropped anyway. */
const SLIDE_FALLBACK_MS = 300

interface BadgeValue {
  readonly count: number
  readonly label: string
}

/** One row of a view, rendered from its registry entry. */
function NavItem({
  entry,
  pathname,
  projectKey,
  badge: fixedBadge,
}: {
  readonly entry: NavEntry
  readonly pathname: string
  readonly projectKey?: string
  readonly badge?: BadgeValue | undefined
}) {
  const label = entry.label()
  const live = useLiveBadge(entry.liveBadge)
  const badge =
    fixedBadge ??
    (entry.liveBadge === undefined
      ? undefined
      : { count: live, label: entry.liveBadge.label(live) })
  const count = badge?.count ?? 0
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        render={
          <Link to={entryPath(entry, projectKey)} activeOptions={{ exact: entry.exact === true }} />
        }
        data-nav-key={entry.id}
        isActive={isEntryActive(entry, pathname, projectKey)}
        tooltip={badge !== undefined && count > 0 ? `${label} (${badge.label})` : label}
      >
        <NavIcon name={entry.icon} />
        <SidebarMenuLabel>{label}</SidebarMenuLabel>
        {badge !== undefined && <SidebarMenuBadge count={count} label={badge.label} />}
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

/** A titled list of rows. The title names the list for screen readers, in the rail too. */
function NavSection({
  title,
  action,
  className,
  children,
}: {
  readonly title: string | undefined
  readonly action?: ReactNode
  readonly className?: string
  readonly children: ReactNode
}) {
  const id = useId()
  return (
    <SidebarGroup className={className}>
      {title !== undefined && <SidebarGroupLabel id={id}>{title}</SidebarGroupLabel>}
      {action}
      <SidebarMenu aria-labelledby={title === undefined ? undefined : id}>{children}</SidebarMenu>
    </SidebarGroup>
  )
}

/** Live badge values; only the workspace view shows badges. */
function useBadges(): Readonly<Record<NavBadge, BadgeValue>> {
  const { t } = useLingui()
  const inbox = useInboxUnreadCount()
  const chat = useChatUnreadTotal()
  return {
    inbox: { count: inbox, label: t`${inbox} unread notifications` },
    chat: { count: chat, label: t`${chat} unread messages` },
  }
}

/** The groups of `view` with their entries, skipping empty groups. */
function groupsOf(
  entries: ReadonlyArray<NavEntry>,
  view: NavView,
): ReadonlyArray<readonly [NavGroup, ReadonlyArray<NavEntry>]> {
  return VIEW_GROUPS[view]
    .map((group) => [group, entries.filter((entry) => entry.group === group)] as const)
    .filter(([, list]) => list.length > 0)
}

function accessFor(me: Me, project: ProjectSummary | undefined): NavAccess {
  return { admin: isWorkspaceAdmin(me.role), manager: project?.myRole === "manager" }
}

/** "Back to workspace": the last workspace page visited in this tab, or home. */
function BackItem() {
  const { t } = useLingui()
  const label = t`Back to workspace`
  return (
    <SidebarGroup className="pb-0">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            render={<Link to={workspaceBackPath()} />}
            data-nav-key="back"
            tooltip={label}
            className="text-fg-muted"
          >
            <ArrowLeft aria-hidden="true" className="rtl:-scale-x-100" />
            <SidebarMenuLabel>{label}</SidebarMenuLabel>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  )
}

/** The icon-sized form of `ProjectKey`: the key tile that stands for a project in menus and the rail. */
export function ProjectKeyTile({ projectKey }: { readonly projectKey: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-5 shrink-0 items-center justify-center rounded-md border border-line font-mono text-[10px] font-medium text-fg-muted"
    >
      {projectKey.slice(0, 3)}
    </span>
  )
}

const projectName = (project: ProjectSummary) => (project.name === "" ? project.key : project.name)

function RecentsGroup({ pathname }: { readonly pathname: string }) {
  const { t } = useLingui()
  const open = useRecentsOpen()
  const queryClient = useQueryClient()
  const recents = useQuery(quickFindQuery(""))
  const titleOf = useHitTitle()

  // A page counts as visited after the debounce; refresh the list once it has been recorded.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: searchKeys.quick("") })
    }, RECENT_DEBOUNCE_MS + 500)
    return () => window.clearTimeout(timer)
  }, [pathname, queryClient])

  const items = (recents.data ?? [])
    .filter((hit) => hit.type === "project" || hit.type === "doc" || hit.type === "channel")
    .slice(0, RECENTS_LIMIT)
  if (items.length === 0) return null

  return (
    <Collapsible
      open={open}
      onOpenChange={setRecentsOpen}
      className="px-2 py-1.5 group-data-collapsed/sidebar:hidden"
    >
      <CollapsibleTrigger className="group/recents flex h-7 w-full items-center gap-1 rounded-md px-2 text-start text-xs font-medium text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-focus max-md:h-11">
        <span className="flex-1">
          <Trans>Recents</Trans>
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 motion-safe:transition-transform group-data-panel-open/recents:rotate-90"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <SidebarMenu aria-label={t`Recents`}>
          {items.map((hit) => {
            const Icon =
              hit.type === "project" ? FolderKanban : hit.type === "doc" ? FileText : MessagesSquare
            const to = hit.type === "project" ? `${hit.url}/board` : hit.url
            return (
              <SidebarMenuItem key={hit.entityId}>
                <EntityContextMenu
                  target={{
                    kind: "entity",
                    ref: { id: hit.entityId, restricted: false, deleted: false },
                    href: to,
                  }}
                >
                  <SidebarMenuButton
                    render={<Link to={to} />}
                    data-nav-key={`recent:${hit.entityId}`}
                    isActive={pathname === to}
                  >
                    <Icon aria-hidden="true" className="text-fg-muted" />
                    <SidebarMenuLabel title={titleOf(hit)}>{titleOf(hit)}</SidebarMenuLabel>
                  </SidebarMenuButton>
                </EntityContextMenu>
              </SidebarMenuItem>
            )
          })}
        </SidebarMenu>
      </CollapsibleContent>
    </Collapsible>
  )
}

function ProjectRow({
  project,
  pinned,
  active,
}: {
  readonly project: ProjectSummary
  readonly pinned: boolean
  readonly active: boolean
}) {
  const { t } = useLingui()
  const name = projectName(project)
  return (
    <SidebarMenuItem>
      <EntityContextMenu target={{ kind: "project", project }}>
        <SidebarMenuButton
          render={<Link to="/p/$key/board" params={{ key: project.key }} />}
          data-nav-key={`project:${project.id}`}
          tooltip={name}
          className="pe-14 max-md:pe-24"
          isActive={active}
        >
          <ProjectKeyTile projectKey={project.key} />
          <SidebarMenuLabel>{name}</SidebarMenuLabel>
        </SidebarMenuButton>
      </EntityContextMenu>
      <div className="absolute inset-y-0 end-1 flex items-center gap-0.5 group-data-collapsed/sidebar:hidden">
        <button
          type="button"
          aria-pressed={pinned}
          aria-label={pinned ? t`Unpin ${name}` : t`Pin ${name}`}
          title={pinned ? t`Unpin` : t`Pin to sidebar`}
          onClick={() => setProjectPinned(project.id, !pinned)}
          className={`flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-tint hover:text-fg focus-visible:outline-2 focus-visible:outline-focus max-md:size-11 [&_svg]:size-3.5 ${pinned ? "" : "opacity-0 group-hover/menu-item:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"}`}
        >
          {pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
        </button>
        <div className="opacity-0 group-hover/menu-item:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
          <EntityActionsButton
            target={{ kind: "project", project }}
            label={t`Actions for ${name}`}
            size="icon-sm"
          />
        </div>
      </div>
    </SidebarMenuItem>
  )
}

function ProjectsGroup({ pathname }: { readonly pathname: string }) {
  const { t } = useLingui()
  const projects = useQuery(projectsQuery)
  const pins = usePinnedProjects()
  const [createOpen, setCreateOpen] = useState(false)
  const all = projects.data ?? []
  const pinned = pins.flatMap((id) => all.filter((project) => project.id === id))
  const rest = all.filter((project) => project.status === "active" && !pins.includes(project.id))
  const shown = [...pinned, ...rest].slice(0, SIDEBAR_PROJECT_LIMIT)
  const currentKey = projectKeyFromPath(pathname)
  const viewAll = t`View all projects`

  return (
    <NavSection
      title={t`Projects`}
      action={
        <SidebarGroupAction
          aria-label={t`New project`}
          title={t`New project`}
          onClick={() => setCreateOpen(true)}
        >
          <Plus aria-hidden="true" />
        </SidebarGroupAction>
      }
    >
      {shown.map((project) => (
        <ProjectRow
          key={project.id}
          project={project}
          pinned={pins.includes(project.id)}
          active={project.key === currentKey}
        />
      ))}
      <SidebarMenuItem>
        <SidebarMenuButton
          render={<Link to="/projects" />}
          data-nav-key="all-projects"
          tooltip={viewAll}
          className="text-fg-muted"
        >
          <FolderKanban aria-hidden="true" />
          <SidebarMenuLabel>{viewAll}</SidebarMenuLabel>
        </SidebarMenuButton>
      </SidebarMenuItem>
      <ProjectCreateDialog open={createOpen} onOpenChange={setCreateOpen} />
    </NavSection>
  )
}

function WorkspaceView({ me, pathname }: { readonly me: Me; readonly pathname: string }) {
  const { t } = useLingui()
  const entries = navEntriesFor(useNavigationEntries(), "sidebar", accessFor(me, undefined))
  const badges = useBadges()
  const groups = groupsOf(entries, "workspace").filter(([group]) => group !== "footer")
  const item = (entry: NavEntry) => (
    <NavItem
      key={entry.id}
      entry={entry}
      pathname={pathname}
      badge={entry.badge === undefined ? undefined : badges[entry.badge]}
    />
  )
  const section = (group: NavGroup) => {
    const list = groups.find(([candidate]) => candidate === group)?.[1]
    if (list === undefined) return null
    return (
      <NavSection key={group} title={navGroupLabel(group)}>
        {list.map(item)}
      </NavSection>
    )
  }
  return (
    <nav aria-label={t`Workspace`} className="flex flex-col pb-2">
      {section("primary")}
      <RecentsGroup pathname={pathname} />
      {section("workspace")}
      {section("knowledge")}
      <ProjectsGroup pathname={pathname} />
      {section("components")}
    </nav>
  )
}

/** Project name and key; the menu switches to another project on the same page. */
function ProjectSwitcher({
  project,
  projectKey,
}: {
  readonly project: ProjectSummary | undefined
  readonly projectKey: string
}) {
  const { t } = useLingui()
  const projects = useQuery(projectsQuery)
  const name = project === undefined ? projectKey : projectName(project)
  const others = (projects.data ?? []).filter(
    (candidate) => candidate.status === "active" && candidate.key !== projectKey,
  )
  return (
    <SidebarGroup className="pb-0">
      <SidebarMenu>
        <SidebarMenuItem>
          <Menu>
            <MenuTrigger render={<SidebarMenuButton tooltip={name} className="h-10 max-md:h-12" />}>
              <ProjectKeyTile projectKey={projectKey} />
              <SidebarMenuLabel className="grid leading-tight">
                <span className="truncate font-semibold">{name}</span>
                <span className="truncate font-mono text-xs text-fg-muted">{projectKey}</span>
              </SidebarMenuLabel>
              <span className="sr-only">{t`Switch project`}</span>
              <ChevronsUpDown
                aria-hidden="true"
                className="ms-auto text-fg-muted group-data-collapsed/sidebar:hidden"
              />
            </MenuTrigger>
            <MenuContent align="start" side="bottom" className="w-60">
              {others.map((candidate) => (
                <MenuLinkItem
                  key={candidate.id}
                  render={<Link to="/p/$key/board" params={{ key: candidate.key }} />}
                >
                  <ProjectKeyTile projectKey={candidate.key} />
                  <span className="truncate">{projectName(candidate)}</span>
                </MenuLinkItem>
              ))}
              {others.length > 0 && <MenuSeparator />}
              <MenuLinkItem render={<Link to="/projects" />}>
                <FolderKanban aria-hidden="true" />
                <Trans>View all projects</Trans>
              </MenuLinkItem>
            </MenuContent>
          </Menu>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  )
}

function ProjectView({ me, pathname }: { readonly me: Me; readonly pathname: string }) {
  const { t } = useLingui()
  const projectKey = projectKeyFromPath(pathname) ?? ""
  const projects = useQuery(projectsQuery)
  const project = projects.data?.find((candidate) => candidate.key === projectKey)
  const entries = navEntriesFor(
    useNavigationEntries(),
    "sidebar",
    accessFor(me, project),
    "project",
  )
  return (
    <>
      <BackItem />
      <ProjectSwitcher project={project} projectKey={projectKey} />
      <nav aria-label={t`Project views`}>
        <NavSection title={undefined}>
          {entries.map((entry) => (
            <NavItem key={entry.id} entry={entry} pathname={pathname} projectKey={projectKey} />
          ))}
        </NavSection>
      </nav>
    </>
  )
}

/** The admin console or settings view: Back, a heading, then the view's groups. */
function SectionView({
  me,
  pathname,
  view,
  title,
}: {
  readonly me: Me
  readonly pathname: string
  readonly view: "admin" | "settings"
  readonly title: string
}) {
  const entries = navEntriesFor(useNavigationEntries(), "sidebar", accessFor(me, undefined), view)
  return (
    <>
      <BackItem />
      <h2 className="px-4 pt-3 pb-1 text-base font-semibold text-fg-strong group-data-collapsed/sidebar:sr-only">
        {title}
      </h2>
      <nav aria-label={title}>
        {groupsOf(entries, view).map(([group, list]) => (
          <NavSection key={group} title={navGroupLabel(group)}>
            {list.map((entry) => (
              <NavItem key={entry.id} entry={entry} pathname={pathname} />
            ))}
          </NavSection>
        ))}
      </nav>
    </>
  )
}

function ViewContent({
  me,
  view,
  pathname,
}: {
  readonly me: Me
  readonly view: NavView
  readonly pathname: string
}) {
  const { t } = useLingui()
  switch (view) {
    case "workspace":
      return <WorkspaceView me={me} pathname={pathname} />
    case "project":
      return <ProjectView me={me} pathname={pathname} />
    case "admin":
      return <SectionView me={me} pathname={pathname} view="admin" title={t`Admin console`} />
    case "settings":
      return <SectionView me={me} pathname={pathname} view="settings" title={t`Settings`} />
  }
}

/** Where a layer sits: sliding out, sliding in (only after a change), or in place. */
const layerPosition = (leaving: boolean, slide: Slide): string => {
  if (leaving) return slide.forward ? "-translate-x-full" : "translate-x-full"
  if (!slide.entered) return "translate-x-0"
  return slide.forward
    ? "translate-x-0 starting:translate-x-full"
    : "translate-x-0 starting:-translate-x-full"
}

interface Layer {
  readonly view: NavView
  readonly pathname: string
}

interface Slide {
  readonly current: Layer
  readonly leaving: Layer | null
  /** Deeper (into a project, admin or settings) slides in from the end edge. */
  readonly forward: boolean
  /** The current view arrived through a change, so it slides in; the first one does not. */
  readonly entered: boolean
}

/**
 * The sliding views of the sidebar. The URL picks the view, so reloads, Back and links from
 * anywhere show the right one. On a change the old view slides out (200 ms, transform only, none
 * with reduced motion) and is `inert` at once, so only the new view is reachable. A change that
 * follows a press inside the sidebar moves focus into the new view; returning to the workspace
 * view puts it back on the item that opened the other view.
 */
export function SidebarViews({ me }: { readonly me: Me }) {
  const location = useRouterState({ select: (state) => state.location })
  const pathname = location.pathname
  const view = sidebarViewFor(pathname)
  const reducedMotion = useReducedMotion()
  const [slide, setSlide] = useState<Slide>({
    current: { view, pathname },
    leaving: null,
    forward: true,
    entered: false,
  })
  const containerRef = useRef<HTMLDivElement>(null)
  const interaction = useRef<{ readonly at: number; readonly key: string | null } | null>(null)
  const returnKey = useRef<string | null>(null)

  if (slide.current.view !== view) {
    setSlide({
      current: { view, pathname },
      leaving: reducedMotion ? null : slide.current,
      forward: view !== "workspace",
      entered: true,
    })
  } else if (slide.current.pathname !== pathname) {
    setSlide({ ...slide, current: { view, pathname } })
  }

  useEffect(() => {
    if (view === "workspace") rememberWorkspacePath(location.href)
  }, [view, location.href])

  // Drop the old view once it has slid out; the timer covers a missed `transitionend`.
  useEffect(() => {
    if (slide.leaving === null) return
    const timer = window.setTimeout(
      () => setSlide((state) => ({ ...state, leaving: null })),
      SLIDE_FALLBACK_MS,
    )
    return () => window.clearTimeout(timer)
  }, [slide.leaving])

  const previousView = useRef(view)
  useLayoutEffect(() => {
    const from = previousView.current
    previousView.current = view
    if (from === view) return
    const press = interaction.current
    interaction.current = null
    const recent = press !== null && performance.now() - press.at < INTERACTION_WINDOW_MS
    if (from === "workspace") returnKey.current = recent ? press.key : null
    if (!recent) return
    const layer = containerRef.current?.querySelector(`[data-view-layer="${view}"]`)
    if (layer === null || layer === undefined) return
    const back =
      view === "workspace" && returnKey.current !== null
        ? layer.querySelector<HTMLElement>(`[data-nav-key="${CSS.escape(returnKey.current)}"]`)
        : null
    const target =
      back ??
      layer.querySelector<HTMLElement>('nav [aria-current="page"]') ??
      layer.querySelector<HTMLElement>("nav a[href]")
    target?.focus({ preventScroll: true })
  }, [view])

  const recordPress = (event: { readonly target: EventTarget }) => {
    const element = event.target instanceof Element ? event.target : null
    interaction.current = {
      at: performance.now(),
      key: element?.closest<HTMLElement>("[data-nav-key]")?.dataset["navKey"] ?? null,
    }
  }

  const layers = slide.leaving === null ? [slide.current] : [slide.leaving, slide.current]
  return (
    <div
      ref={containerRef}
      className="relative min-h-0 flex-1 overflow-hidden"
      onPointerDownCapture={recordPress}
      onKeyDownCapture={(event) => {
        if (event.key === "Enter" || event.key === " ") recordPress(event)
      }}
    >
      {layers.map((layer) => {
        const leaving = layer === slide.leaving
        return (
          <SidebarContent
            key={layer.view}
            data-view-layer={leaving ? undefined : layer.view}
            inert={leaving}
            onTransitionEnd={(event) => {
              if (leaving && event.target === event.currentTarget) {
                setSlide((state) => ({ ...state, leaving: null }))
              }
            }}
            className={`absolute inset-0 transition-transform duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none ${layerPosition(leaving, slide)}`}
          >
            <ViewContent me={me} view={layer.view} pathname={layer.pathname} />
          </SidebarContent>
        )
      })}
    </div>
  )
}
