import { DocsShortcutGroup } from "./docs/docs-shortcuts.tsx"
import { Trans, useLingui } from "@lingui/react/macro"
import { useEffect, type ReactNode } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { Kbd, KbdGroup } from "@audit/ui/kbd.tsx"
import { modKey } from "../lib/platform.ts"
import { useNavigationEntries } from "./shell/navigation.tsx"
import { isShortcutBlocked } from "./shortcuts-keys.ts"
import {
  setShortcutsHelpOpen,
  toggleShortcutsHelp,
  useShortcutsHelpOpen,
} from "./shortcuts-store.ts"

/** Global `?` dialog listing shortcuts. Ignored while typing or inside other dialogs/menus. */
export function ShortcutsHelp() {
  const { t } = useLingui()
  const open = useShortcutsHelpOpen()
  const goEntries = useNavigationEntries().filter((entry) => entry.goKey !== undefined)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "?" || isShortcutBlocked(event)) return
      event.preventDefault()
      toggleShortcutsHelp()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  return (
    <Dialog open={open} onOpenChange={setShortcutsHelpOpen}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <Trans>Keyboard shortcuts</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>Single-key shortcuts work when focus is not in a text field.</Trans>
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-5 text-sm">
          <ShortcutGroup heading={t`General`}>
            <ShortcutRow keys={[`${modKey()}+K`]} label={t`Open the command palette`} />
            <ShortcutRow keys={["?"]} label={t`Show this list`} />
            <ShortcutRow keys={[`${modKey()}+\\`]} label={t`Collapse or expand the sidebar`} />
            <ShortcutRow keys={["Shift+F10"]} label={t`Open actions for the focused item`} />
            <ShortcutRow
              keys={["←", "→", "Home", "End"]}
              label={t`In a toolbar (message actions, formatting), move between its buttons; the toolbar is one Tab stop`}
            />
            <ShortcutRow keys={["Esc"]} label={t`Close a thread or the details panel`} />
          </ShortcutGroup>
          <ShortcutGroup heading={t`Navigation`}>
            <ShortcutRow keys={["/"]} label={t`Search`} />
            {goEntries.map((entry) => {
              const place = entry.label()
              return (
                <ShortcutRow
                  key={entry.id}
                  keys={["g", entry.goKey ?? ""]}
                  label={t`Go to ${place}`}
                />
              )
            })}
          </ShortcutGroup>
          <ShortcutGroup heading={t`Lists`}>
            <ShortcutRow keys={["j", "k"]} label={t`Move between rows, cards, or inbox items`} />
            <ShortcutRow
              keys={["e"]}
              label={t`Open the selected task; archive the selected inbox item`}
            />
            <ShortcutRow keys={["r"]} label={t`Mark the selected inbox item read or unread`} />
            <ShortcutRow keys={["x"]} label={t`Select or deselect the inbox item`} />
          </ShortcutGroup>
          <ShortcutGroup heading={t`Calendar`}>
            <ShortcutRow keys={["t"]} label={t`Go to today`} />
            <ShortcutRow keys={["p", "n"]} label={t`Previous or next period`} />
            <ShortcutRow keys={["m", "w", "d", "a"]} label={t`Month, week, day or agenda view`} />
            <ShortcutRow keys={["c"]} label={t`New event`} />
          </ShortcutGroup>
          <ShortcutGroup heading={t`Board`}>
            <ShortcutRow
              keys={["↑", "↓", "←", "→"]}
              label={t`Move between cards and columns; the cards are one Tab stop`}
            />
            <ShortcutRow keys={["Home", "End"]} label={t`First or last card of the column`} />
            <ShortcutRow
              keys={["Tab"]}
              label={t`From a card, reach its drag handle, checkbox and menu`}
            />
            <ShortcutRow
              keys={["Space"]}
              label={t`On the drag handle, pick the card up; arrows move it, Space drops it`}
            />
            <ShortcutRow keys={["c"]} label={t`Quick-add a card in the board column`} />
            <ShortcutRow
              keys={["a", "l", "m"]}
              label={t`Assign, label, or move the focused card`}
            />
            <ShortcutRow keys={["x"]} label={t`Select or deselect the focused card`} />
          </ShortcutGroup>
          <DocsShortcutGroup Group={ShortcutGroup} Row={ShortcutRow} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ShortcutGroup({
  heading,
  children,
}: {
  readonly heading: string
  readonly children: ReactNode
}) {
  return (
    <section className="grid gap-2">
      <h3 className="text-xs font-medium uppercase text-fg-muted">{heading}</h3>
      <dl className="grid grid-cols-[10rem_1fr] items-center gap-x-4 gap-y-2">{children}</dl>
    </section>
  )
}

function ShortcutRow({
  keys,
  label,
}: {
  readonly keys: ReadonlyArray<string>
  readonly label: string
}) {
  return (
    <>
      <dt>
        <KbdGroup>
          {keys.map((key) => (
            <Kbd key={key}>{key}</Kbd>
          ))}
        </KbdGroup>
      </dt>
      <dd>{label}</dd>
    </>
  )
}
