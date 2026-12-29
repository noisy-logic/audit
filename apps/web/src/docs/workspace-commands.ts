/**
 * The docs workspace's keys and palette commands: the switcher (Ctrl/⌘ O), reading (Ctrl/⌘ E),
 * focus (Ctrl/⌘ .), new note (Ctrl/⌘ Alt N), split (Ctrl/⌘ Alt \), today's note (Ctrl/⌘ Shift D)
 * and the tab's history (Ctrl/⌘ Alt ←/→).
 */
import { docFocus, setDocFocus, toggleDocFocus } from "@audit/web-core/docs/focus"
import {
  registerQuickSwitcherShortcut,
  setQuickSwitcherOpen,
} from "@audit/web-core/docs/quick-switcher"
import { registerShortcut } from "@audit/web-core/shortcuts/keys"
import { t } from "@lingui/core/macro"
import CalendarDays from "lucide-solid/icons/calendar-days"
import FilePlus from "lucide-solid/icons/file-plus"
import Search from "lucide-solid/icons/search"
import { onCleanup, onMount } from "solid-js"
import { usePaletteCommands } from "../shell/palette.tsx"

export interface WorkspaceCommands {
  readonly writable: () => boolean
  readonly toggleReading: () => void
  readonly newNote: () => void
  readonly toggleSplit: () => void
  readonly openDaily: () => void
  /** The move through the tab's history that way, or `undefined` when there is none. */
  readonly step: (way: -1 | 1) => (() => void) | undefined
}

export const useWorkspaceCommands = (commands: WorkspaceCommands) => {
  const history = (way: -1 | 1) => (event: KeyboardEvent) => {
    const move = commands.step(way)
    if (move === undefined) return
    event.preventDefault()
    move()
  }
  onMount(() => {
    const stops = [
      registerQuickSwitcherShortcut(),
      registerShortcut({
        chord: { code: "KeyE", shift: false, alt: false },
        run: (event) => {
          event.preventDefault()
          commands.toggleReading()
        },
      }),
      registerShortcut({
        chord: { code: "Period", shift: false, alt: false },
        run: (event) => {
          event.preventDefault()
          toggleDocFocus()
        },
      }),
      registerShortcut({
        keys: ["Escape"],
        capture: true,
        blocked: (event) => !docFocus.get() || event.defaultPrevented,
        run: () => setDocFocus(false),
      }),
      registerShortcut({
        chord: { code: "KeyN", alt: true, shift: false },
        run: (event) => {
          event.preventDefault()
          if (commands.writable()) commands.newNote()
        },
      }),
      registerShortcut({
        chord: { code: "Backslash", alt: true, shift: false },
        // Before the sidebar's own Ctrl+\ (any Alt), which would take it too.
        capture: true,
        run: (event) => {
          event.preventDefault()
          event.stopPropagation()
          commands.toggleSplit()
        },
      }),
      registerShortcut({
        chord: { code: "KeyD", shift: true, alt: false },
        run: (event) => {
          event.preventDefault()
          commands.openDaily()
        },
      }),
      registerShortcut({ chord: { code: "ArrowLeft", alt: true, shift: false }, run: history(-1) }),
      registerShortcut({ chord: { code: "ArrowRight", alt: true, shift: false }, run: history(1) }),
    ]
    onCleanup(() => {
      for (const stop of stops) stop()
    })
  })

  usePaletteCommands(() => [
    ...(commands.writable()
      ? [
          {
            id: "docs-new",
            label: t`New document`,
            icon: FilePlus,
            shortcut: "Ctrl Alt N",
            onSelect: () => commands.newNote(),
          },
        ]
      : []),
    {
      id: "docs-switcher",
      label: t`Open a document`,
      icon: Search,
      shortcut: "Ctrl O",
      keywords: [t`Quick switcher`],
      onSelect: () => setQuickSwitcherOpen(true),
    },
    {
      id: "docs-daily",
      label: t`Open today's daily note`,
      icon: CalendarDays,
      shortcut: "Ctrl Shift D",
      onSelect: () => commands.openDaily(),
    },
  ])
}
