import { useLingui } from "@lingui/react/macro"
import { isMacPlatform, modKey } from "@audit/web-core/platform"
import type { ComponentType, ReactNode } from "react"

/**
 * The docs editor's keys, as in Obsidian. Where the browser keeps a key for itself (Ctrl/⌘+N, T,
 * W and Shift+T), the same command takes Alt as well; the row says so.
 */
export const DocsShortcutGroup = ({
  Group: ShortcutGroup,
  Row: ShortcutRow,
}: {
  // The help dialog's own group and row, so the docs keys look like every other group.
  readonly Group: ComponentType<{ readonly heading: string; readonly children: ReactNode }>
  readonly Row: ComponentType<{ readonly keys: ReadonlyArray<string>; readonly label: string }>
}) => {
  const { t } = useLingui()
  const mod = modKey()
  const alt = isMacPlatform() ? "⌥" : "Alt"
  return (
    <>
      <ShortcutGroup heading={t`Docs`}>
        <ShortcutRow
          keys={[`${mod}+O`]}
          label={t`Quick switcher: open a doc by title, alias or heading`}
        />
        <ShortcutRow keys={[`${mod}+Enter`]} label={t`In the quick switcher, open in a new tab`} />
        <ShortcutRow keys={[`${mod}+Shift+F`]} label={t`Search all docs`} />
        <ShortcutRow keys={[`${mod}+G`]} label={t`Open the graph view`} />
        <ShortcutRow keys={[`${mod}+Shift+D`]} label={t`Open today's daily note`} />
        <ShortcutRow
          keys={[`${mod}+${alt}+N`]}
          label={t`New note (${mod}+N belongs to the browser)`}
        />
        <ShortcutRow keys={[`${mod}+E`]} label={t`Switch between reading and editing`} />
        <ShortcutRow keys={[`${mod}+.`]} label={t`Focus mode`} />
      </ShortcutGroup>
      <ShortcutGroup heading={t`File tree`}>
        <ShortcutRow
          keys={["↑", "↓", "Home", "End"]}
          label={t`Move between docs; the tree is one Tab stop`}
        />
        <ShortcutRow keys={["→", "←"]} label={t`Open or close a folder, or go in or up`} />
        <ShortcutRow keys={["a–z"]} label={t`Go to the next doc whose name starts so`} />
        <ShortcutRow keys={["Enter"]} label={t`Open the doc`} />
        <ShortcutRow
          keys={["Space", "Shift+↑", "Shift+↓"]}
          label={t`Select the doc, or extend the selection`}
        />
        <ShortcutRow keys={["F2"]} label={t`Rename the doc`} />
        <ShortcutRow keys={["Delete"]} label={t`Delete the doc or the selection, after asking`} />
      </ShortcutGroup>
      <ShortcutGroup heading={t`Tabs and panes`}>
        <ShortcutRow
          keys={[`${mod}+${alt}+T`]}
          label={t`New tab (${mod}+T belongs to the browser)`}
        />
        <ShortcutRow
          keys={[`${mod}+${alt}+W`]}
          label={t`Close the active tab (${mod}+W belongs to the browser)`}
        />
        <ShortcutRow
          keys={[`${mod}+${alt}+Shift+T`]}
          label={t`Reopen the last closed tab (${mod}+Shift+T belongs to the browser)`}
        />
        <ShortcutRow
          keys={["Ctrl+Tab", `${mod}+${alt}+PageDown`]}
          label={t`Next tab; with Shift or PageUp, the previous one`}
        />
        <ShortcutRow keys={[`${mod}+${alt}+←`, `${mod}+${alt}+→`]} label={t`Back and forward`} />
        <ShortcutRow keys={[`${mod}+Click`]} label={t`Open a doc link in a new tab`} />
        <ShortcutRow keys={[`${mod}+${alt}+Click`]} label={t`Open a doc link in the other pane`} />
        <ShortcutRow keys={["Shift+Enter"]} label={t`Open the focused doc to the side`} />
        <ShortcutRow
          keys={[`${mod}+${alt}+\\`]}
          label={t`Open the last tab to the side, or close the split`}
        />
      </ShortcutGroup>
      <ShortcutGroup heading={t`Editing`}>
        <ShortcutRow
          keys={[`${mod}+F`, `${mod}+H`]}
          label={t`Find, and find and replace, in the note`}
        />
        <ShortcutRow
          keys={[`${alt}+↑`, `${alt}+↓`]}
          label={t`Move the line or list item up or down`}
        />
        <ShortcutRow keys={["Tab", "Shift+Tab"]} label={t`Indent or unindent a list item`} />
        <ShortcutRow keys={[`${mod}+]`, `${mod}+[`]} label={t`Indent or unindent a list item`} />
        <ShortcutRow keys={[`${mod}+L`]} label={t`Toggle the checkbox, or make the line a task`} />
        <ShortcutRow
          keys={isMacPlatform() ? ["⌘+Alt+[", "⌘+Alt+]"] : ["Ctrl+Shift+[", "Ctrl+Shift+]"]}
          label={t`Fold or unfold the section at the cursor`}
        />
        <ShortcutRow keys={["[["]} label={t`Link to another doc or task`} />
        <ShortcutRow keys={["![["]} label={t`Embed a doc, section, block or file`} />
        <ShortcutRow
          keys={["#", "^", "|"]}
          label={t`In a link: a heading, a block, then the text it shows`}
        />
        <ShortcutRow keys={["Shift+Enter"]} label={t`In the link list, link what you typed`} />
        <ShortcutRow keys={["@"]} label={t`Mention a person`} />
        <ShortcutRow
          keys={[`${alt}+←`, `${alt}+→`]}
          label={t`In the mention list, change the type shown`}
        />
        <ShortcutRow keys={["/"]} label={t`Open editor commands`} />
      </ShortcutGroup>
    </>
  )
}
