import Blocks from "lucide-solid/icons/blocks"
import Columns3 from "lucide-solid/icons/columns-3"
import BookOpen from "lucide-solid/icons/book-open"
import Boxes from "lucide-solid/icons/boxes"
import CircleHelp from "lucide-solid/icons/circle-question-mark"
import FileText from "lucide-solid/icons/file-text"
import FormInput from "lucide-solid/icons/rectangle-ellipsis"
import LayoutPanelTop from "lucide-solid/icons/layout-panel-top"
import Layers from "lucide-solid/icons/layers"
import ListChecks from "lucide-solid/icons/list-checks"
import Menu from "lucide-solid/icons/menu"
import Moon from "lucide-solid/icons/moon"
import Navigation from "lucide-solid/icons/navigation"
import Palette from "lucide-solid/icons/palette"
import Settings from "lucide-solid/icons/settings"
import ShieldCheck from "lucide-solid/icons/shield-check"
import Sun from "lucide-solid/icons/sun"
import Table from "lucide-solid/icons/table"
import TextCursorInput from "lucide-solid/icons/text-cursor-input"
import { createSignal, For, Match, onCleanup, onMount, Show, Switch, type JSX } from "solid-js"
import { applyAccent } from "../src/accent.ts"
import { IconButton } from "../src/button.tsx"
import { SegmentedControl } from "../src/choice.tsx"
import { CommandPalette } from "../src/command.tsx"
import { Menu as KitMenu } from "../src/menu.tsx"
import {
  Sidebar,
  SidebarCollapse,
  SidebarContent,
  SidebarGroup,
  SidebarItem,
  SidebarSearch,
} from "../src/sidebar.tsx"
import { KitProvider } from "../src/strings.tsx"
import { Toaster } from "../src/toast.tsx"
import { Actions } from "./sections/actions.tsx"
import { Data } from "./sections/data.tsx"
import { Feedback } from "./sections/feedback.tsx"
import { Fields } from "./sections/fields.tsx"
import { Foundations } from "./sections/foundations.tsx"
import { NavigationSection } from "./sections/navigation.tsx"
import { Overlays } from "./sections/overlays.tsx"
import { Selection } from "./sections/selection.tsx"
import { BoardSample, BoardTopbar } from "./samples/board.tsx"
import { ConfirmSample } from "./samples/confirm.tsx"
import { ObjectSample, ObjectTopbar } from "./samples/object.tsx"
import { SettingsSample } from "./samples/settings.tsx"
import { TableSample } from "./samples/table.tsx"
import type { Icon } from "../src/button.tsx"

type Page = {
  id: string
  label: string
  icon: Icon
  group: "Components" | "Samples"
  view: () => JSX.Element
  /** Replaces the top bar's trail (object pages put their breadcrumb there). */
  topbar?: () => JSX.Element
}

const pages: ReadonlyArray<Page> = [
  {
    id: "foundations",
    label: "Foundations",
    icon: Palette,
    group: "Components",
    view: Foundations,
  },
  { id: "actions", label: "Actions", icon: Blocks, group: "Components", view: Actions },
  { id: "fields", label: "Fields", icon: TextCursorInput, group: "Components", view: Fields },
  { id: "selection", label: "Selection", icon: FormInput, group: "Components", view: Selection },
  {
    id: "navigation",
    label: "Navigation",
    icon: Navigation,
    group: "Components",
    view: NavigationSection,
  },
  { id: "overlays", label: "Overlays", icon: Layers, group: "Components", view: Overlays },
  { id: "feedback", label: "Feedback", icon: BookOpen, group: "Components", view: Feedback },
  { id: "data", label: "Data", icon: Table, group: "Components", view: Data },
  {
    id: "settings",
    label: "Settings page",
    icon: Settings,
    group: "Samples",
    view: SettingsSample,
  },
  { id: "table", label: "Table page", icon: ListChecks, group: "Samples", view: TableSample },
  {
    id: "confirm",
    label: "Confirm it is you",
    icon: ShieldCheck,
    group: "Samples",
    view: ConfirmSample,
  },
  {
    id: "board",
    label: "Board",
    icon: Columns3,
    group: "Samples",
    view: BoardSample,
    topbar: BoardTopbar,
  },
  {
    id: "object",
    label: "Object page",
    icon: LayoutPanelTop,
    group: "Samples",
    view: ObjectSample,
    topbar: ObjectTopbar,
  },
]

const pageFromHash = () => location.hash.replace(/^#\/?/, "") || "foundations"

export const App = () => {
  const [page, setPage] = createSignal(pageFromHash())
  const [dark, setDark] = createSignal(document.documentElement.classList.contains("dark"))
  const [collapsed, setCollapsed] = createSignal(false)
  const [mobileOpen, setMobileOpen] = createSignal(false)
  const [width, setWidth] = createSignal(260)
  const [palette, setPalette] = createSignal(false)
  const [query, setQuery] = createSignal("")

  onMount(() => {
    const onHash = () => {
      setPage(pageFromHash())
      setMobileOpen(false)
      document.getElementById("main")?.scrollTo(0, 0)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        setPalette(true)
      }
    }
    window.addEventListener("hashchange", onHash)
    window.addEventListener("keydown", onKey)
    onCleanup(() => {
      window.removeEventListener("hashchange", onHash)
      window.removeEventListener("keydown", onKey)
    })
  })

  const setTheme = (theme: string) => {
    setDark(theme === "dark")
    document.documentElement.classList.toggle("dark", theme === "dark")
    localStorage.setItem("kit-theme", theme)
  }

  const current = () => pages.find((candidate) => candidate.id === page()) ?? (pages[0] as Page)

  return (
    <KitProvider>
      <div class="flex h-dvh overflow-hidden bg-surface text-fg">
        <Sidebar
          label="Gallery"
          collapsed={collapsed()}
          onCollapsedChange={setCollapsed}
          mobileOpen={mobileOpen()}
          onMobileOpenChange={setMobileOpen}
          width={width()}
          onWidthChange={setWidth}
          header={
            <a
              href="#/foundations"
              class="flex min-w-0 items-center gap-2 rounded-md px-1 py-1 text-base font-semibold text-fg-strong"
            >
              <Boxes size={20} aria-hidden="true" class="shrink-0" />
              <span class="truncate">Audit kit</span>
            </a>
          }
          footer={
            <>
              <SidebarCollapse />
              <IconButton label="Help" icon={CircleHelp} size="sm" variant="ghost" />
            </>
          }
        >
          <SidebarSearch label="Quick search…" shortcut="⌘K" onClick={() => setPalette(true)} />
          <SidebarContent>
            <For each={["Components", "Samples"] as const}>
              {(group, index) => (
                <SidebarGroup label={group} first={index() === 0}>
                  <For each={pages.filter((candidate) => candidate.group === group)}>
                    {(candidate) => (
                      <SidebarItem
                        label={candidate.label}
                        icon={candidate.icon}
                        href={`#/${candidate.id}`}
                        current={candidate.id === page()}
                        badge={candidate.id === "object" ? "New" : undefined}
                        badgeDashed
                      />
                    )}
                  </For>
                </SidebarGroup>
              )}
            </For>
          </SidebarContent>
        </Sidebar>
        <div class="flex min-w-0 flex-1 flex-col">
          <header class="flex h-14.5 shrink-0 items-center gap-2 border-b border-line px-4 lg:px-10">
            <IconButton
              class="md:hidden"
              label="Open navigation"
              icon={Menu}
              variant="ghost"
              onClick={() => setMobileOpen(true)}
            />
            <Show
              when={current().topbar}
              fallback={
                <p class="flex min-w-0 items-center gap-1.5 text-base">
                  <span class="text-fg-subtle max-sm:hidden">{current().group}</span>
                  <span class="text-fg-placeholder max-sm:hidden" aria-hidden="true">
                    /
                  </span>
                  <span class="truncate font-medium text-fg-strong">{current().label}</span>
                </p>
              }
            >
              {(topbar) => topbar()()}
            </Show>
            <AccentMenu />
            <SegmentedControl
              class="max-sm:hidden"
              label="Theme"
              iconOnly
              value={dark() ? "dark" : "light"}
              onChange={setTheme}
              options={[
                { value: "light", label: "Light", icon: Sun },
                { value: "dark", label: "Dark", icon: Moon },
              ]}
            />
          </header>
          <main id="main" class="relative min-h-0 flex-1 overflow-y-auto">
            <Switch>
              <For each={pages}>
                {(candidate) => (
                  <Match when={candidate.id === current().id}>{candidate.view()}</Match>
                )}
              </For>
            </Switch>
          </main>
        </div>
        <CommandPalette
          open={palette()}
          onOpenChange={(open) => {
            setPalette(open)
            if (!open) setQuery("")
          }}
          label="Go to a page"
          placeholder="Search pages and components…"
          query={query()}
          onQueryChange={setQuery}
          groups={[
            {
              label: "Pages",
              items: pages.map((candidate) => ({
                id: candidate.id,
                label: candidate.label,
                icon: candidate.icon,
                hint: candidate.group,
                onSelect: () => {
                  location.hash = `#/${candidate.id}`
                },
              })),
            },
          ]}
          tips={
            <p class="flex items-center gap-2 px-2 pt-3 text-sm text-fg-subtle">
              <FileText size={14} aria-hidden="true" />
              <span>
                Start with <code class="font-mono text-fg">doc:</code>,{" "}
                <code class="font-mono text-fg">task:</code> or{" "}
                <code class="font-mono text-fg">chan:</code> to search one kind.
              </span>
            </p>
          }
        />
        <Toaster />
      </div>
    </KitProvider>
  )
}

const accents = ["blue", "violet", "green", "teal", "red", "amber"]

/** A preset's colour as `#rrggbb`, the form a workspace keeps its accent in. */
const presetHex = (accent: string): string => {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 1
  const paint = canvas.getContext("2d")
  if (paint === null) return ""
  paint.fillStyle = getComputedStyle(document.documentElement)
    .getPropertyValue(`--accent-preset-${accent}`)
    .trim()
  paint.fillRect(0, 0, 1, 1)
  const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data
  return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`
}

/** Tries the look with other workspace accents (also `?accent=green`). */
const AccentMenu = () => {
  const [accent, setAccent] = createSignal(
    new URLSearchParams(location.search).get("accent") ?? "blue",
  )
  applyAccent(presetHex(accent()))
  return (
    <div class="ms-auto max-sm:hidden">
      <KitMenu
        placement="bottom-end"
        entries={[
          {
            type: "radio",
            value: accent(),
            onChange: (next) => {
              setAccent(next)
              applyAccent(presetHex(next))
            },
            options: accents.map((value) => ({
              value,
              label: value[0]?.toUpperCase() + value.slice(1),
            })),
          },
        ]}
        trigger={(trigger) => (
          <IconButton {...trigger} label="Workspace accent" icon={Palette} tooltip={false} />
        )}
      />
    </div>
  )
}
