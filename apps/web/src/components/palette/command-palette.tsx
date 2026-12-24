import { useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  Command,
} from "@audit/ui/command.tsx"
import { useTheme, type ThemeMode } from "@audit/ui/theme.tsx"
import { useSidebar } from "@audit/ui/sidebar.tsx"
import { isWorkspaceAdmin } from "@audit/domain/roles"
import type { SearchHit } from "@audit/domain/search/schema"
import { modKey } from "../../lib/platform.ts"
import type { Me } from "@audit/domain/identity/schema"
import { LOCALE_NAMES, LOCALES, useChangeLocale } from "../../lib/locale.ts"
import { projectsQuery } from "../../lib/queries.ts"
import { quickFindQuery } from "../../lib/search.ts"
import {
  setCommandPaletteOpen,
  toggleCommandPalette,
  useCommandPaletteOpen,
} from "./palette-store.ts"
import { useHitTitle } from "../chat/hit-title.ts"
import { setQuickSwitcherOpen } from "../docs/quick-switcher.tsx"
import { ComponentPaletteResults } from "../extensions/palette-results.tsx"
import { todayIn, useOpenDailyNote } from "../docs/daily-note.tsx"
import {
  entryPath,
  type NavEntry,
  type NavView,
  navEntriesFor,
  type LiveBadge,
  projectKeyFromPath,
  useLiveBadge,
  useNavigationEntries,
  viewOfGroup,
} from "../shell/navigation.tsx"

const THEMES: ReadonlyArray<ThemeMode> = ["light", "dark", "system"]

/** An installed component's count beside its entry, named for screen readers. */
function LiveCount({ badge }: { readonly badge: LiveBadge }) {
  const count = useLiveBadge(badge)
  if (count <= 0) return null
  return (
    <span className="ms-auto shrink-0 rounded-full bg-accent px-1.5 text-xs font-medium text-accent-fg tabular-nums">
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{badge.label(count)}</span>
    </span>
  )
}

/** Whether every word of `query` starts a word of the entry's label or keywords. */
const matchesQuery = (entry: NavEntry, query: string): boolean => {
  const words = [entry.label(), ...(entry.keywords ?? [])].join(" ").toLowerCase().split(/\s+/)
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((part) => part !== "")
    .every((part) => words.some((word) => word.startsWith(part)))
}

/**
 * Global command palette, opened with Ctrl/⌘K or `openCommandPalette()`. Quick find lists recent
 * items when the query is empty and matching items otherwise; actions navigate or change preferences.
 */
export function CommandPalette({ me }: { readonly me: Me }) {
  const { t } = useLingui()
  const open = useCommandPaletteOpen()
  const [query, setQuery] = useState("")
  const navigate = useNavigate()
  const router = useRouter()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const { setTheme } = useTheme()
  const projects = useQuery(projectsQuery)
  const titleOf = useHitTitle()
  const hits = useQuery({ ...quickFindQuery(query.trim()), enabled: open })
  const changeLocale = useChangeLocale(me)
  const openDaily = useOpenDailyNote()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault()
        toggleCommandPalette()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  const onOpenChange = (next: boolean) => {
    setCommandPaletteOpen(next)
    if (!next) setQuery("")
  }

  /** Closes the palette before running the chosen action so focus returns to the page. */
  const choose = (action: () => void) => {
    onOpenChange(false)
    action()
  }

  const pathProjectKey = projectKeyFromPath(pathname)
  const currentProjectKey = pathProjectKey ?? projects.data?.[0]?.key
  const themeLabels: Record<ThemeMode, string> = {
    light: t`Light theme`,
    dark: t`Dark theme`,
    system: t`System theme`,
  }
  const emptyQuery = query.trim() === ""

  const { toggleSidebar } = useSidebar()
  const pathProject = projects.data?.find((project) => project.key === pathProjectKey)
  const navEntries = navEntriesFor(useNavigationEntries(), "palette", {
    admin: isWorkspaceAdmin(me.role),
    manager: pathProject?.myRole === "manager",
  }).filter(
    (entry) =>
      (viewOfGroup(entry.group) !== "project" || pathProjectKey !== undefined) &&
      matchesQuery(entry, query),
  )
  const navGroups: ReadonlyArray<readonly [NavView, string]> = [
    ["workspace", t`Navigate`],
    ["project", pathProject === undefined ? t`Project` : `${pathProject.key} ${pathProject.name}`],
    ["settings", t`Settings`],
    ["admin", t`Admin console`],
  ]
  const hitTypeLabel = (type: SearchHit["type"]): string => {
    const labels: Record<SearchHit["type"], string> = {
      task: t`Task`,
      doc: t`Doc`,
      message: t`Message`,
      channel: t`Channel`,
      event: t`Event`,
      user: t`Person`,
      team: t`Team`,
      project: t`Project`,
      board: t`Board`,
      calendar: t`Calendar`,
      comment: t`Comment`,
      file: t`File`,
      space: t`Space`,
    }
    return labels[type]
  }
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title={t`Command palette`}>
      <Command label={t`Search or run a command`} shouldFilter={false}>
        <CommandInput
          placeholder={t`Search or run a command…`}
          value={query}
          onValueChange={setQuery}
        />
        <CommandList>
          <CommandEmpty>{t`No matches.`}</CommandEmpty>
          {(hits.data ?? []).length > 0 && (
            <CommandGroup heading={emptyQuery ? t`Recent` : t`Results`}>
              {(hits.data ?? []).map((hit) => {
                const projectKey = projects.data?.find((p) => p.id === hit.projectId)?.key
                return (
                  <CommandItem
                    key={hit.entityId}
                    value={`hit-${hit.entityId}`}
                    onSelect={() => choose(() => void router.history.push(hit.url))}
                  >
                    <span className="min-w-0 truncate">{titleOf(hit)}</span>
                    <span className="ms-auto shrink-0 text-xs text-fg-muted">
                      {hitTypeLabel(hit.type)}
                      {projectKey !== undefined ? ` · ${projectKey}` : ""}
                    </span>
                  </CommandItem>
                )
              })}
            </CommandGroup>
          )}
          <ComponentPaletteResults
            query={query}
            open={(href) => choose(() => void router.history.push(href))}
          />
          {navGroups.map(([view, heading]) => {
            const items = navEntries.filter((entry) => viewOfGroup(entry.group) === view)
            if (items.length === 0) return null
            return (
              <CommandGroup key={view} heading={heading}>
                {items.map((entry) => {
                  const to = entryPath(entry, pathProjectKey)
                  return (
                    <CommandItem
                      key={entry.id}
                      value={`nav-${entry.id}`}
                      onSelect={() => choose(() => void navigate({ to }))}
                    >
                      {entry.label()}
                      {entry.liveBadge !== undefined && <LiveCount badge={entry.liveBadge} />}
                      {entry.goKey !== undefined && (
                        <CommandShortcut>{`G ${entry.goKey.toUpperCase()}`}</CommandShortcut>
                      )}
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            )
          })}
          <CommandGroup heading={t`Actions`}>
            <CommandItem
              value="action-create-task"
              disabled={currentProjectKey === undefined}
              onSelect={() =>
                choose(() => {
                  if (currentProjectKey === undefined) return
                  void navigate({
                    to: "/p/$key/board",
                    params: { key: currentProjectKey },
                    search: { new: "task" },
                  })
                })
              }
            >
              {t`Create task`}
            </CommandItem>
            <CommandItem
              value="action-new-doc"
              onSelect={() => choose(() => void navigate({ to: "/docs", search: { new: "1" } }))}
            >
              {t`New doc`}
            </CommandItem>
            <CommandItem
              value="action-daily-note"
              onSelect={() => choose(() => openDaily.mutate({ date: todayIn(me.timezone) }))}
            >
              {t`Open today's daily note`}
              <CommandShortcut>{modKey()}+Shift+D</CommandShortcut>
            </CommandItem>
            <CommandItem
              value="action-open-doc"
              onSelect={() => choose(() => setQuickSwitcherOpen(true))}
            >
              {t`Open a doc…`}
              <CommandShortcut>{modKey()}+O</CommandShortcut>
            </CommandItem>
            <CommandItem
              value="action-new-event"
              onSelect={() =>
                choose(() => void navigate({ to: "/calendar", search: { new: "1" } }))
              }
            >
              {t`New event`}
            </CommandItem>
            <CommandItem
              value="action-new-project"
              onSelect={() =>
                choose(() => void navigate({ to: "/projects", search: { new: "1" } }))
              }
            >
              {t`New project`}
            </CommandItem>
            <CommandItem
              value="action-my-tasks"
              onSelect={() => choose(() => void navigate({ to: "/my-tasks" }))}
            >
              {t`Go to My tasks`}
            </CommandItem>
            <CommandItem
              value="action-inbox"
              onSelect={() => choose(() => void navigate({ to: "/inbox" }))}
            >
              {t`Inbox`}
            </CommandItem>
            <CommandItem
              value="action-toggle-sidebar"
              onSelect={() => choose(() => toggleSidebar())}
            >
              {t`Toggle sidebar`}
              <CommandShortcut>{modKey()}+\</CommandShortcut>
            </CommandItem>
          </CommandGroup>
          <CommandGroup heading={t`Switch theme`}>
            {THEMES.map((mode) => (
              <CommandItem
                key={mode}
                value={`theme-${mode}`}
                onSelect={() => choose(() => setTheme(mode))}
              >
                {themeLabels[mode]}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading={t`Switch language`}>
            {LOCALES.map((locale) => (
              <CommandItem
                key={locale}
                value={`locale-${locale}`}
                onSelect={() => choose(() => changeLocale.mutate(locale))}
              >
                {LOCALE_NAMES[locale]}
                <CommandShortcut>{locale}</CommandShortcut>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
