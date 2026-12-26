import type { ProjectSummary } from "@audit/domain/projects/schema"
import { CommandPalette, type CommandGroup, type CommandItem } from "@audit/kit/command"
import { matchesQuery, preferredRow, SEARCH_DELAY_MS } from "@audit/web-core/palette/match"
import { setCommandPaletteOpen } from "@audit/web-core/palette/store"
import { quickFindQuery } from "@audit/web-core/search"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { useNavigate, useRouter } from "@tanstack/solid-router"
import CircleCheck from "lucide-solid/icons/circle-check"
import FileText from "lucide-solid/icons/file-text"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import History from "lucide-solid/icons/rotate-ccw-clock"
import { createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import { usePaletteOpen } from "../lib/reactive.ts"
import { hasScreen } from "./nav.ts"

/** Commands the open page offers in the palette ("Create task" on a board). */
const [pageSources, setPageSources] = createSignal<
  ReadonlyArray<Accessor<ReadonlyArray<CommandItem>>>
>([])

/** Adds the page's commands to the palette for as long as the page is open. */
export const usePaletteCommands = (commands: Accessor<ReadonlyArray<CommandItem>>) => {
  setPageSources((sources) => [...sources, commands])
  onCleanup(() => setPageSources((sources) => sources.filter((source) => source !== commands)))
}

const HIT = "hit:"

export interface PaletteProps {
  /** Workspace commands: new project, theme, shortcuts, sign out. */
  readonly commands: Accessor<ReadonlyArray<CommandItem>>
  /** Places of the navigation registry that have a page. */
  readonly places: Accessor<ReadonlyArray<CommandItem>>
  readonly projects: Accessor<ReadonlyArray<ProjectSummary>>
}

/**
 * The command palette (Ctrl/⌘K, `/`): the page's and the workspace's commands, the places to go
 * and the projects, filtered by the words typed, then what the search finds. With nothing typed
 * it lists the items opened recently. Results that have no page in this interface yet are left out.
 */
export const Palette = (props: PaletteProps) => {
  const open = usePaletteOpen()
  const router = useRouter()
  const navigate = useNavigate()
  const [query, setQuery] = createSignal("")
  const [searched, setSearched] = createSignal("")
  let timer: number | undefined
  const type = (next: string) => {
    setQuery(next)
    window.clearTimeout(timer)
    timer = window.setTimeout(() => setSearched(next.trim()), SEARCH_DELAY_MS)
  }
  onCleanup(() => window.clearTimeout(timer))

  // With nothing typed the server answers with the recent items.
  const hits = useQuery(() => ({ ...quickFindQuery(searched()), enabled: open() }))
  const shownHits = createMemo(() => (hits.data ?? []).filter((hit) => hasScreen(router, hit.url)))

  const local = createMemo(() => {
    const words = query()
    const projectItems: ReadonlyArray<CommandItem> = props.projects().map((project) => ({
      id: `project:${project.id}`,
      label: `${project.key} ${project.name}`,
      icon: FolderKanban,
      hint: t`Project`,
      onSelect: () => void navigate({ href: `/p/${project.key}/board` }),
    }))
    const keep = (item: CommandItem) => matchesQuery([item.label, ...(item.keywords ?? [])], words)
    return {
      commands: [...pageSources().flatMap((source) => source()), ...props.commands()].filter(keep),
      places: [...props.places(), ...projectItems].filter(keep),
    }
  })

  const hitItems = createMemo((): ReadonlyArray<CommandItem> =>
    shownHits().map((hit) => ({
      id: `${HIT}${hit.entityId}`,
      label: hit.title,
      icon:
        query().trim() === ""
          ? History
          : hit.type === "task"
            ? CircleCheck
            : hit.type === "project"
              ? FolderKanban
              : FileText,
      onSelect: () => void navigate({ href: hit.url }),
    })),
  )

  const groups = createMemo((): ReadonlyArray<CommandGroup> => [
    { label: t`Commands`, items: local().commands },
    { label: t`Go to`, items: local().places },
    {
      label: query().trim() === "" ? t`Recent` : t`Results`,
      items: searched() === query().trim() ? hitItems() : [],
    },
  ])

  return (
    <CommandPalette
      open={open()}
      onOpenChange={(next) => {
        setCommandPaletteOpen(next)
        if (!next) {
          setQuery("")
          setSearched("")
        }
      }}
      label={t`Search or run a command`}
      placeholder={t`Search or run a command…`}
      query={query()}
      onQueryChange={type}
      groups={groups()}
      filter={false}
      busy={query().trim() !== "" && (searched() !== query().trim() || hits.isFetching)}
      preferred={preferredRow(
        query(),
        local().commands.map((item) => ({ value: item.id, label: item.label })),
        hitItems()[0]?.id,
      )}
      tips={
        <p class="px-2 pt-3 pb-1 text-sm text-fg-subtle">
          {t`Type a task's title or key, a project, or a command.`}
        </p>
      }
    />
  )
}
