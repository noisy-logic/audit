import type { Me } from "@audit/domain/identity/schema"
import { isWorkspaceAdmin, roleAtLeast } from "@audit/domain/roles"
import { cx, iconButton } from "@audit/kit/recipes.ts"
import type { CommandItem } from "@audit/kit/command"
import { createMedia } from "@audit/kit/media.ts"
import { Sidebar, SidebarCollapse } from "@audit/kit/sidebar"
import {
  entryPath,
  isEntryActive,
  navEntriesFor,
  projectSlugFromPath,
  sidebarViewFor,
  type NavEntry,
} from "@audit/web-core/navigation"
import { featureCommands } from "@audit/web-core/palette/commands"
import { registerPaletteShortcut } from "@audit/web-core/palette/store"
import { projectsQuery } from "@audit/web-core/queries"
import { quickFindQuery } from "@audit/web-core/search"
import { registerHelpShortcut, openShortcutsHelp } from "@audit/web-core/shortcuts/help-store"
import { registerNavigationShortcuts } from "@audit/web-core/shortcuts/navigation"
import { sidebarCollapsed, sidebarWidth } from "@audit/web-core/sidebar"
import { signOut } from "@audit/web-core/sign-out-flow"
import { resolveTheme } from "@audit/web-core/theme"
import { t } from "@lingui/core/macro"
import { useQueries, useQuery } from "@tanstack/solid-query"
import { useLocation, useNavigate, useRouter, useRouterState } from "@tanstack/solid-router"
import CircleHelp from "lucide-solid/icons/circle-question-mark"
import FolderPlus from "lucide-solid/icons/folder-plus"
import Keyboard from "lucide-solid/icons/keyboard"
import LogOut from "lucide-solid/icons/log-out"
import PanelLeft from "lucide-solid/icons/panel-left"
import Settings from "lucide-solid/icons/settings"
import SunMoon from "lucide-solid/icons/sun-moon"
import UserPlus from "lucide-solid/icons/user-plus"
import { setOpenPath } from "@audit/web-core/extensions/open-context"
import { featurePanels } from "@audit/web-core/extensions/panels"
import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
  Suspense,
  type Accessor,
  type JSX,
} from "solid-js"
import { lazy } from "../lib/lazy.ts"
import { ConfirmHost } from "../actions/entity-menu.tsx"
import { useOpenItem } from "../lib/open-item.ts"
import {
  fromStore,
  useNavigationEntries,
  useOnline,
  useShortcutsHelpOpen,
  useSingleKeys,
  useSystemDark,
} from "../lib/reactive.ts"
import { ConnectionNotice } from "./connection-notice.tsx"
import { hasScreen, navIcon } from "./nav.ts"
import { Palette } from "./palette.tsx"
import { PhoneBar } from "./phone-bar.tsx"
import { ReauthDialog } from "./reauth-dialog.tsx"
import { OfflinePage } from "./route-states.tsx"
import { railRequested } from "./sidebar-rail.ts"
import { SidebarNav, WorkspaceMenu } from "./sidebar-nav.tsx"
import { chooseTheme, useTheme } from "./theme.ts"
import { createTopBarSlot, TopBar, TopBarProvider } from "./top-bar.tsx"
import { ZoneNotice } from "./zone-notice.tsx"
import { UserMenu } from "./user-menu.tsx"

// Panels of the whole app come with a component: their code loads only once one is there, in a
// Suspense of its own, or the boundary above the shell would take the page away while it loads.
const PanelToggles = lazy(() =>
  import("../components/panels.tsx").then((module) => ({ default: module.PanelToggles })),
)
// The keyboard map loads the first time it is opened: most visits never open it.
const ShortcutsHelp = lazy(() =>
  import("./shortcuts-help.tsx").then((module) => ({ default: module.ShortcutsHelp })),
)
const PanelDock = lazy(() =>
  import("../components/panels.tsx").then((module) => ({ default: module.PanelDock })),
)

/**
 * The signed-in frame: the sidebar (a drawer and a bottom bar on phones), the top bar, the page,
 * the command palette and the keyboard map. Every list of places comes from the navigation
 * registry, less the places this interface has no page for yet.
 */
export const AppShell = (props: { me: Accessor<Me>; children: JSX.Element }) => {
  const router = useRouter()
  const navigate = useNavigate()
  const location = useLocation()
  const pathname = () => location().pathname
  const projectSlug = () => projectSlugFromPath(pathname())
  const view = () => sidebarViewFor(pathname())
  const panels = fromStore(featurePanels)
  createEffect(on(pathname, setOpenPath))
  const theme = useTheme(props.me)
  const systemDark = useSystemDark()
  const chosenCollapsed = fromStore(sidebarCollapsed)
  // Below 1280 px a part of the page may ask for room (a task open beside the board): the sidebar
  // shows its rail meanwhile, unless the person opens it again themselves.
  const narrow = createMedia("(max-width: 79.99rem)")
  const phone = createMedia("(max-width: 47.99rem)")
  const [released, setReleased] = createSignal(false)
  createEffect(on(railRequested, () => setReleased(false)))
  const railed = () => railRequested() && narrow() && !released()
  const collapsed = () => chosenCollapsed() || railed()
  const setCollapsed = (next: boolean) => {
    if (!next && railed()) setReleased(true)
    if (!next && !chosenCollapsed()) return
    sidebarCollapsed.set(next)
  }
  const width = fromStore(sidebarWidth)
  const [drawer, setDrawer] = createSignal(false)
  const slot = createTopBarSlot()

  const projects = useQuery(() => projectsQuery)
  const recents = useQuery(() => quickFindQuery(""))
  const projectList = () => (projects.data ?? []).filter((project) => !project.metadataOnly)
  const project = () => projectList().find((candidate) => candidate.slug === projectSlug())
  useOpenItem(() => {
    const open = project()
    return open === undefined ? null : { kind: "project", id: open.id, title: open.name ?? "" }
  }, "project")
  const recentList = createMemo(() =>
    (recents.data ?? []).filter((hit) => hasScreen(router, hit.url)),
  )

  const access = () => ({
    admin: isWorkspaceAdmin(props.me().role),
    manager: roleAtLeast(project()?.myRole ?? "viewer", "manager"),
  })
  const allEntries = useNavigationEntries()
  const extraCommands = fromStore(featureCommands)
  const singleKeys = useSingleKeys()
  const helpOpen = useShortcutsHelpOpen()
  const [helpOpened, setHelpOpened] = createSignal(false)
  createEffect(() => helpOpen() && setHelpOpened(true))
  /** The places this interface has a page for; components' pages come with their own. */
  const hasPage = (entry: NavEntry) =>
    entry.id.startsWith("component:") || hasScreen(router, entryPath(entry, projectSlug() ?? "_"))
  // An entry that applies only sometimes (a feature that may be off) is asked about once it has a
  // page; until the answer comes it stays out, so nothing shows and then goes.
  const gated = createMemo(() =>
    allEntries().filter((entry) => entry.available !== undefined && hasPage(entry)),
  )
  const gates = useQueries(() => ({
    queries: gated().map((entry) => ({
      queryKey: entry.available?.queryKey ?? [],
      queryFn: () => entry.available?.queryFn() ?? Promise.resolve(false),
      staleTime: 60_000,
    })),
  }))
  // `isPending` first: an answer read before it is in suspends the boundary above the whole shell.
  const shown = (entry: NavEntry) => {
    if (!hasPage(entry)) return false
    if (entry.available === undefined) return true
    const gate = gates[gated().indexOf(entry)]
    return gate !== undefined && !gate.isPending && gate.data === true
  }
  const entries = createMemo(() => allEntries().filter(shown))

  // The sidebar slides forward into a project and back out of it.
  const [direction, setDirection] = createSignal<"forward" | "back">("forward")
  createEffect(
    on(view, (next, previous) => {
      if (previous !== undefined) setDirection(next === "workspace" ? "back" : "forward")
    }),
  )
  // "Back" leads to the view's parent, named the same every time: a project's is Projects, as in
  // its breadcrumb; the admin console's and the settings' is Home. The browser's Back keeps history.
  const backHref = () => (view() === "project" ? "/projects" : "/")
  // A navigation closes the phone drawer.
  createEffect(on(pathname, () => setDrawer(false), { defer: true }))

  // Offline, a page whose data was never read waits for it without end (its reads are paused):
  // after a moment it says so, under its own name, and draws itself once the connection is back.
  const online = useOnline()
  const navigating = useRouterState({ select: (state) => state.status === "pending" })
  const [stuckOffline, setStuckOffline] = createSignal(false)
  createEffect(() => {
    setStuckOffline(false)
    if (!navigating() || online()) return
    const timer = setTimeout(() => setStuckOffline(true), 2000)
    onCleanup(() => clearTimeout(timer))
  })
  const pendingTitle = () =>
    entries()
      .find((entry) => isEntryActive(entry, pathname(), projectSlug()))
      ?.label() ?? t`This page is not available offline.`

  onMount(() => {
    const stops = [
      registerPaletteShortcut(),
      registerHelpShortcut(),
      registerNavigationShortcuts((path) => void navigate({ href: path }), shown),
    ]
    onCleanup(() => {
      for (const stop of stops) stop()
    })
  })

  const toggleTheme = () =>
    chooseTheme(resolveTheme(theme(), systemDark()) === "dark" ? "light" : "dark")

  const commands = (): ReadonlyArray<CommandItem> => [
    {
      id: "new-project",
      label: t`New project`,
      icon: FolderPlus,
      onSelect: () => void navigate({ to: "/projects", search: { new: true } }),
    },
    {
      id: "theme",
      label:
        resolveTheme(theme(), systemDark()) === "dark"
          ? t`Switch to the light theme`
          : t`Switch to the dark theme`,
      icon: SunMoon,
      keywords: [t`Theme`, t`Dark`, t`Light`],
      onSelect: toggleTheme,
    },
    {
      id: "sidebar",
      label: collapsed() ? t`Expand the sidebar` : t`Collapse the sidebar`,
      icon: PanelLeft,
      onSelect: () => setCollapsed(!collapsed()),
    },
    {
      id: "shortcuts",
      label: t`Keyboard shortcuts`,
      icon: Keyboard,
      shortcut: singleKeys() ? "?" : undefined,
      onSelect: openShortcutsHelp,
    },
    {
      id: "sign-out",
      label: t`Sign out`,
      icon: LogOut,
      onSelect: () => void signOut(props.me().userId),
    },
    // Installed components' commands, while they are available.
    ...extraCommands().map((command) => ({
      id: `feature:${command.id}`,
      label: command.label(),
      icon: navIcon(command.icon ?? "puzzle"),
      keywords: command.keywords,
      shortcut: command.shortcut,
      onSelect: command.run,
    })),
  ]

  const places = (): ReadonlyArray<CommandItem> =>
    navEntriesFor(entries(), "palette", access())
      .filter((entry) => entry.group !== "project" || projectSlug() !== undefined)
      .map((entry) => ({
        id: `place:${entry.id}`,
        label: entry.label(),
        icon: navIcon(entry.icon),
        keywords: entry.keywords,
        shortcut:
          entry.goKey === undefined || !singleKeys() ? undefined : `G ${entry.goKey.toUpperCase()}`,
        onSelect: () => void navigate({ href: entryPath(entry, projectSlug()) }),
      }))

  return (
    <TopBarProvider slot={slot}>
      <div class="flex h-dvh overflow-hidden bg-surface text-fg">
        <a
          href="#main"
          class="fixed start-3 top-3 z-50 -translate-y-20 rounded-lg bg-surface px-3 py-2 text-base font-medium text-fg-strong shadow-lg ring-1 ring-line focus:translate-y-0"
        >
          {t`Skip to content`}
        </a>
        <Sidebar
          // On a phone it is the drawer behind More, beside the tab bar: two navigations, two names.
          label={phone() ? t`Menu` : t`Primary`}
          collapsed={collapsed()}
          onCollapsedChange={setCollapsed}
          width={width()}
          onWidthChange={(next) => sidebarWidth.set(next)}
          mobileOpen={drawer()}
          mobileSide="end"
          onMobileOpenChange={setDrawer}
          header={
            <WorkspaceMenu
              name={props.me().workspace.name}
              logoFileId={props.me().workspace.logoFileId}
              entries={[
                {
                  label: t`New project`,
                  icon: FolderPlus,
                  onSelect: () => void navigate({ to: "/projects", search: { new: true } }),
                },
                ...(access().admin
                  ? [
                      {
                        label: t`Invite people`,
                        icon: UserPlus,
                        onSelect: () => void navigate({ to: "/admin/invites" }),
                      },
                      {
                        label: t`Workspace settings`,
                        icon: Settings,
                        onSelect: () => void navigate({ to: "/admin/workspace" }),
                      },
                    ]
                  : []),
              ]}
            />
          }
          footer={
            <>
              <SidebarCollapse />
              <button
                type="button"
                class={cx(
                  iconButton("ghost", "sm"),
                  "text-fg-subtle hover:text-fg pointer-coarse:hidden",
                )}
                aria-label={t`Keyboard shortcuts`}
                aria-keyshortcuts={singleKeys() ? "?" : undefined}
                onClick={openShortcutsHelp}
              >
                <CircleHelp size={16} aria-hidden="true" />
              </button>
            </>
          }
        >
          <SidebarNav
            me={props.me()}
            pathname={pathname()}
            view={view()}
            direction={direction()}
            projectSlug={projectSlug()}
            project={project()}
            access={access()}
            entries={entries}
            projects={projectList}
            recents={recentList}
            backHref={backHref()}
          />
        </Sidebar>
        {/* On a short window (a phone on its side, 400 % zoom) the bars and the notice scroll
            away with the page: the column scrolls, not the main area inside it. */}
        <div id="page" class="relative flex min-w-0 flex-1 flex-col short:overflow-y-auto">
          <TopBar
            slot={slot}
            end={
              <>
                <Show when={panels().length > 0}>
                  <Suspense>
                    <PanelToggles />
                  </Suspense>
                </Show>
                <UserMenu me={props.me()} theme={theme} />
              </>
            }
          />
          <ZoneNotice zone={props.me().timezone} />
          <main
            id="main"
            tabIndex={-1}
            class="relative flex min-h-0 flex-1 flex-col overflow-y-auto outline-none short:shrink-0 short:basis-auto short:overflow-visible"
          >
            <Show when={!stuckOffline()} fallback={<OfflinePage title={pendingTitle()} />}>
              {props.children}
            </Show>
          </main>
          <PhoneBar
            entries={() =>
              navEntriesFor(entries(), "phone-tab", access()).filter(
                (entry) => entry.group !== "project",
              )
            }
            pathname={pathname()}
            drawerOpen={drawer()}
            onMore={() => setDrawer(true)}
          />
        </div>
        <Show when={panels().length > 0}>
          <Suspense>
            <PanelDock />
          </Suspense>
        </Show>
        <Palette commands={commands} places={places} projects={projectList} />
        <Show when={helpOpened()}>
          <Suspense>
            <ShortcutsHelp
              places={() =>
                entries().flatMap((entry) =>
                  entry.goKey === undefined
                    ? []
                    : [{ keys: ["G", entry.goKey.toUpperCase()], label: entry.label() }],
                )
              }
              singleKeys={singleKeys()}
            />
          </Suspense>
        </Show>
        <ConnectionNotice />
        <ConfirmHost />
        <ReauthDialog />
      </div>
    </TopBarProvider>
  )
}
