import { Dialog } from "@audit/kit/dialog"
import { kbd } from "@audit/kit/recipes.ts"
import { TOAST_KEY } from "@audit/kit/toast"
import { modKey } from "@audit/web-core/platform"
import { setShortcutsHelpOpen } from "@audit/web-core/shortcuts/help-store"
import { t } from "@lingui/core/macro"
import { For, type Accessor } from "solid-js"
import { useShortcutsHelpOpen } from "../lib/reactive.ts"

/** One shortcut: the keys pressed together or one after the other, and what they do. */
export interface ShortcutLine {
  readonly keys: ReadonlyArray<string>
  readonly label: string
}

/**
 * The keyboard map (`?`): every shortcut of the places the app has, in groups. Plain keys never
 * fire while typing in a field.
 */
export const ShortcutsHelp = (props: { places: Accessor<ReadonlyArray<ShortcutLine>> }) => {
  const open = useShortcutsHelpOpen()
  const mod = modKey()
  const groups = (): ReadonlyArray<{ title: string; lines: ReadonlyArray<ShortcutLine> }> => [
    {
      title: t`Everywhere`,
      lines: [
        { keys: [mod, "K"], label: t`Search or run a command` },
        { keys: ["/"], label: t`Search` },
        { keys: [mod, "\\"], label: t`Collapse or expand the sidebar` },
        { keys: ["?"], label: t`Show this list` },
        { keys: [TOAST_KEY], label: t`Go to the notifications (Undo)` },
      ],
    },
    { title: t`Go to`, lines: props.places() },
    {
      title: t`Board`,
      lines: [
        { keys: ["N"], label: t`New task` },
        { keys: ["↑", "↓", "←", "→"], label: t`Move between cards` },
        { keys: ["Home", "End"], label: t`First or last card of the column` },
        { keys: ["C"], label: t`Add a task to the column` },
        { keys: ["X"], label: t`Select the card` },
        { keys: ["L"], label: t`Labels of the card` },
        { keys: [mod, "Click"], label: t`Add a card to the selection` },
        { keys: ["Shift", "Click"], label: t`Select the cards in between` },
        { keys: ["Space"], label: t`Pick up or drop the card (on its grip)` },
        { keys: ["Shift", "F10"], label: t`Card menu` },
        { keys: ["Esc"], label: t`Clear the selection` },
      ],
    },
    {
      title: t`Docs`,
      lines: [
        { keys: [mod, "O"], label: t`Quick switcher: open a doc by title, alias or heading` },
        { keys: [mod, "Alt", "N"], label: t`New doc` },
        { keys: [mod, "Shift", "D"], label: t`Open today's daily note` },
        { keys: [mod, "E"], label: t`Switch between editing and reading` },
        { keys: [mod, "."], label: t`Focus on the doc; Esc to come back` },
        { keys: [mod, "Alt", "\\"], label: t`Open or close the split` },
        { keys: [mod, "Alt", "←"], label: t`Back in the tab's history` },
        { keys: [mod, "Alt", "→"], label: t`Forward in the tab's history` },
        { keys: ["F2"], label: t`Rename in the file tree` },
      ],
    },
    {
      title: t`Chat`,
      lines: [
        { keys: ["↑", "↓"], label: t`Move between messages` },
        { keys: ["Tab"], label: t`A message's buttons, then the message field` },
        { keys: [t`Any letter`], label: t`Write a message: the field takes what you type` },
        { keys: ["Shift", "F10"], label: t`Message menu` },
      ],
    },
  ]
  return (
    <Dialog
      open={open()}
      onOpenChange={setShortcutsHelpOpen}
      title={t`Keyboard shortcuts`}
      description={t`Single keys work when you are not typing in a field.`}
      size="md"
    >
      <div class="flex flex-col gap-5">
        <For each={groups().filter((group) => group.lines.length > 0)}>
          {(group) => (
            <section>
              <h3 class="pb-1.5 text-sm font-medium text-fg-subtle">{group.title}</h3>
              <dl class="divide-y divide-hairline">
                <For each={group.lines}>
                  {(line) => (
                    <div class="flex items-center justify-between gap-4 py-2">
                      <dt class="text-base text-fg">{line.label}</dt>
                      <dd class="flex shrink-0 items-center gap-1">
                        <For each={line.keys}>{(key) => <kbd class={kbd}>{key}</kbd>}</For>
                      </dd>
                    </div>
                  )}
                </For>
              </dl>
            </section>
          )}
        </For>
      </div>
    </Dialog>
  )
}
