import { useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router"
import { openHref } from "../../lib/entity-links.ts"
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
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
import { EntityContextMenu } from "../actions/entity-menu.tsx"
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

/** How long typing must pause before the palette searches. */
const SEARCH_DELAY_MS = 150

/** `value`, once it has stayed the same for `ms`. */
const useSettled = (value: string, ms: number): string => {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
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

/** Keys with which the person moves the highlighted row themselves. */
const MOVE_KEYS: Readonly<Record<string, true>> = {
  ArrowDown: true,
  ArrowUp: true,
  Home: true,
  End: true,
  PageDown: true,
  PageUp: true,
}

/**
 * Which row is highlighted when the person has not moved it: a command whose name is exactly the
 * query, else the first search result, else cmdk's own pick (`undefined`, the first row).
 */
export const preferredRow = (
  query: string,
  commands: ReadonlyArray<{ readonly value: string; readonly label: string }>,
  firstHit: string | undefined,
): string | undefined => {
  const wanted = query.trim().toLocaleLowerCase()
  if (wanted === "") return firstHit
  return commands.find((command) => command.label.toLocaleLowerCase() === wanted)?.value ?? firstHit
}

/**
 * Global command palette, opened with Ctrl/⌘K or `openCommandPalette()`. Quick find lists recent
 * items when the query is empty and matching items otherwise; actions navigate or change preferences.
 *
 * Results arrive after the commands, so the highlight follows them: when results come in, the
 * first one is highlighted unless the person moved the highlight or typed a command's exact name.
 * Enter pressed while the results for the current query are still loading waits for them.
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
  // Searches start once typing pauses; each newer one aborts the one before (its query's signal).
  const searched = useSettled(query.trim(), SEARCH_DELAY_MS)
  const hits = useQuery({ ...quickFindQuery(searched), enabled: open })
  const changeLocale = useChangeLocale(me)
  const openDaily = useOpenDailyNote()
  // The row the person moved to for this query; cleared whenever the query changes.
  const [moved, setMoved] = useState<{ readonly query: string; readonly value: string } | null>(
    null,
  )
  const moving = useRef(false)
  // cmdk's own pick (the first row after a search), mirrored so the highlight is always controlled.
  const [pick, setPick] = useState("")
  // cmdk re-reads `value` only when the prop changes; a trailing space (it trims) forces that
  // after it picked a row on its own over the one we want.
  const [resync, setResync] = useState(false)
  // Enter was pressed while results were loading; runs once they are in.
  const enterPending = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)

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
    if (!next) {
      setQuery("")
      enterPending.current = false
    }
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
  const actions: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
    { value: "action-create-task", label: t`Create task` },
    { value: "action-new-doc", label: t`New doc` },
    { value: "action-daily-note", label: t`Open today's daily note` },
    { value: "action-open-doc", label: t`Open a doc…` },
    { value: "action-new-event", label: t`New event` },
    { value: "action-new-project", label: t`New project` },
    { value: "action-my-tasks", label: t`Go to My tasks` },
    { value: "action-inbox", label: t`Inbox` },
    { value: "action-toggle-sidebar", label: t`Toggle sidebar` },
  ]
  const label = Object.fromEntries(actions.map((action) => [action.value, action.label]))
  const firstHit = hits.data?.[0]
  const preferred = preferredRow(
    query,
    [
      ...navEntries.map((entry) => ({ value: `nav-${entry.id}`, label: entry.label() })),
      ...actions,
    ],
    firstHit === undefined ? undefined : `hit-${firstHit.entityId}`,
  )
  const userRow = moved?.query === query ? moved.value : undefined
  const wanted = userRow ?? preferred
  const exactCommand = preferred !== undefined && !preferred.startsWith("hit-")
  // Results for this query are on their way: Enter should open the first of them, not whatever
  // happens to be first before they arrive.
  const waiting =
    !emptyQuery &&
    (searched !== query.trim() || hits.isFetching) &&
    userRow === undefined &&
    !exactCommand

  // Runs a deferred Enter on the row highlighted once the results are in.
  const target = wanted ?? pick
  useEffect(() => {
    if (!enterPending.current || waiting) return
    enterPending.current = false
    // By value, not by `data-selected`: cmdk repaints the highlight after this effect runs.
    listRef.current
      ?.querySelector<HTMLElement>(`[cmdk-item][data-value="${CSS.escape(target)}"]`)
      ?.click()
  }, [waiting, target])

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (MOVE_KEYS[event.key] === true || (event.ctrlKey && /^[jknp]$/.test(event.key))) {
      moving.current = true
    } else if (event.key === "Enter" && waiting) {
      event.preventDefault()
      enterPending.current = true
    }
  }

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
      <Command
        label={t`Search or run a command`}
        shouldFilter={false}
        loop
        value={`${wanted ?? pick}${resync ? " " : ""}`}
        onValueChange={(value) => {
          // cmdk also reports its own picks; only a key or the pointer is the person's choice.
          if (moving.current) {
            moving.current = false
            setMoved({ query, value })
          } else if (wanted !== undefined && value !== wanted) setResync((flag) => !flag)
          else setPick(value)
        }}
        onKeyDown={onKeyDown}
      >
        <CommandInput
          placeholder={t`Search or run a command…`}
          value={query}
          onValueChange={(next) => {
            moving.current = false
            setQuery(next)
          }}
        />
        <CommandList
          ref={listRef}
          aria-busy={waiting || undefined}
          onPointerMoveCapture={() => {
            moving.current = true
          }}
        >
          <CommandEmpty>{t`No matches.`}</CommandEmpty>
          {(hits.data ?? []).length > 0 && (
            <CommandGroup heading={emptyQuery ? t`Recent` : t`Results`}>
              {(hits.data ?? []).map((hit) => {
                const projectKey = projects.data?.find((p) => p.id === hit.projectId)?.key
                return (
                  <EntityContextMenu
                    key={hit.entityId}
                    target={{
                      kind: "entity",
                      ref: { id: hit.entityId, restricted: false, deleted: false },
                      href: hit.url,
                    }}
                  >
                    <CommandItem
                      value={`hit-${hit.entityId}`}
                      onSelect={() =>
                        choose(() => openHref(hit.url, (href) => router.history.push(href)))
                      }
                    >
                      <span className="min-w-0 truncate">{titleOf(hit)}</span>
                      <span className="ms-auto shrink-0 text-xs text-fg-muted">
                        {hitTypeLabel(hit.type)}
                        {projectKey !== undefined ? ` · ${projectKey}` : ""}
                      </span>
                    </CommandItem>
                  </EntityContextMenu>
                )
              })}
            </CommandGroup>
          )}
          <ComponentPaletteResults
            query={searched}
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
              {label["action-create-task"]}
            </CommandItem>
            <CommandItem
              value="action-new-doc"
              onSelect={() => choose(() => void navigate({ to: "/docs", search: { new: "1" } }))}
            >
              {label["action-new-doc"]}
            </CommandItem>
            <CommandItem
              value="action-daily-note"
              onSelect={() => choose(() => openDaily.mutate({ date: todayIn(me.timezone) }))}
            >
              {label["action-daily-note"]}
              <CommandShortcut>{modKey()}+Shift+D</CommandShortcut>
            </CommandItem>
            <CommandItem
              value="action-open-doc"
              onSelect={() => choose(() => setQuickSwitcherOpen(true))}
            >
              {label["action-open-doc"]}
              <CommandShortcut>{modKey()}+O</CommandShortcut>
            </CommandItem>
            <CommandItem
              value="action-new-event"
              onSelect={() =>
                choose(() => void navigate({ to: "/calendar", search: { new: "1" } }))
              }
            >
              {label["action-new-event"]}
            </CommandItem>
            <CommandItem
              value="action-new-project"
              onSelect={() =>
                choose(() => void navigate({ to: "/projects", search: { new: "1" } }))
              }
            >
              {label["action-new-project"]}
            </CommandItem>
            <CommandItem
              value="action-my-tasks"
              onSelect={() => choose(() => void navigate({ to: "/my-tasks" }))}
            >
              {label["action-my-tasks"]}
            </CommandItem>
            <CommandItem
              value="action-inbox"
              onSelect={() => choose(() => void navigate({ to: "/inbox" }))}
            >
              {label["action-inbox"]}
            </CommandItem>
            <CommandItem
              value="action-toggle-sidebar"
              onSelect={() => choose(() => toggleSidebar())}
            >
              {label["action-toggle-sidebar"]}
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
