/**
 * The table menu: a small button at the top end corner of the table holding the caret, with rows,
 * columns and the table itself. Alt+F10 reaches it from the text while no text is selected (with
 * text selected it reaches the selection bar), and reaches a code block's bar the same way
 * (`code-bar.ts`); Escape and Tab go back to the text. Each change is one transaction of the
 * ProseMirror table commands: one step to undo, and a plain change of the shared document.
 */
import { IconButton } from "@audit/kit/button"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { t } from "@lingui/core/macro"
import type { Editor } from "@tiptap/core"
import type { Command } from "@tiptap/pm/state"
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
} from "@tiptap/pm/tables"
import TableProperties from "lucide-solid/icons/table-properties"
import { createEffect, createSignal, on, onCleanup, untrack } from "solid-js"
import { Portal } from "solid-js/web"
import { sameFlags, useEditorState } from "./binding.ts"

interface Held {
  readonly kind: "table" | "code" | null
  /** Where the block starts. */
  readonly pos: number
  readonly focused: boolean
  /** No text is selected: Alt+F10 comes here rather than to the selection bar. */
  readonly empty: boolean
}

const NONE: Held = { kind: null, pos: 0, focused: false, empty: true }

/** The innermost table or code block around the selection's start. */
const heldBlock = (editor: Editor): Held => {
  if (!editor.isEditable) return NONE
  const { $from, empty } = editor.state.selection
  for (let depth = $from.depth; depth > 0; depth--) {
    const name = $from.node(depth).type.name
    const kind = name === "table" ? "table" : name === "codeBlock" ? "code" : null
    if (kind !== null) return { kind, pos: $from.before(depth), focused: editor.isFocused, empty }
  }
  return NONE
}

/** The menu of `props.editor`'s tables, drawn in `props.frame`, the positioned element around its text. */
export const TableMenu = (props: {
  readonly editor: Editor
  readonly frame: HTMLElement
  /** Bumped by Alt+F10 in the text. */
  readonly focusRequest: number
}) => {
  let element: HTMLDivElement | undefined
  const state = useEditorState(props.editor, heldBlock, sameFlags)
  const [inside, setInside] = createSignal(false)
  const [menuOpen, setMenuOpen] = createSignal(false)
  const shown = () => state().kind === "table" && (state().focused || inside() || menuOpen())

  // Beside the table's top end corner when the margin has room, else above that corner (over the
  // space between blocks), covering no cell.
  const place = () => {
    const table = props.editor.view.nodeDOM(untrack(state).pos)
    if (!(table instanceof HTMLElement) || element === undefined) return
    const box = table.getBoundingClientRect()
    const frame = props.frame.getBoundingClientRect()
    // The room is what the first box that cuts its overflow (the doc's scroller) leaves.
    let clip = props.frame.parentElement
    while (clip !== null && getComputedStyle(clip).overflowX === "visible")
      clip = clip.parentElement
    const room = (clip ?? document.documentElement).getBoundingClientRect().right - box.right
    const beside = room >= element.offsetWidth + 8
    element.style.top = `${Math.max(0, box.top - frame.top - (beside ? 0 : element.offsetHeight + 2))}px`
    element.style.right = `${frame.right - box.right - (beside ? element.offsetWidth + 4 : 0)}px`
  }
  createEffect(() => {
    if (!shown()) return
    state()
    place()
    window.addEventListener("resize", place)
    onCleanup(() => window.removeEventListener("resize", place))
  })
  createEffect(
    on(
      () => props.focusRequest,
      (request) => {
        const now = untrack(state)
        if (request === 0 || now.kind === null || !now.empty || !now.focused) return
        queueMicrotask(() => {
          if (now.kind === "code") {
            const block = props.editor.view.nodeDOM(now.pos)
            if (block instanceof HTMLElement)
              block.querySelector<HTMLElement>(".rich-code-bar input")?.focus()
            return
          }
          // Shown before the move: the text's blur hides the button before its focusin comes.
          setInside(true)
          element?.querySelector("button")?.focus()
          if (!element?.contains(document.activeElement)) setInside(false)
        })
      },
    ),
  )

  const run = (command: Command) => () => {
    setInside(false)
    const { view } = props.editor
    command(view.state, view.dispatch)
    view.focus()
  }
  const entries = (): ReadonlyArray<MenuEntry> => {
    const { state: now } = props.editor.view
    return [
      { label: t`Insert row above`, onSelect: run(addRowBefore) },
      { label: t`Insert row below`, onSelect: run(addRowAfter) },
      { label: t`Insert column left`, onSelect: run(addColumnBefore) },
      { label: t`Insert column right`, onSelect: run(addColumnAfter) },
      { type: "separator" },
      // The last row or column cannot go; the table can.
      { label: t`Delete row`, disabled: !deleteRow(now), onSelect: run(deleteRow) },
      { label: t`Delete column`, disabled: !deleteColumn(now), onSelect: run(deleteColumn) },
      { label: t`Delete table`, danger: true, onSelect: run(deleteTable) },
    ]
  }
  return (
    <Portal mount={props.frame}>
      <div
        ref={(node) => (element = node)}
        role="toolbar"
        tabIndex={-1}
        aria-label={t`Table`}
        hidden={!shown()}
        class="absolute z-10 flex rounded-lg bg-surface p-0.5 shadow-lg ring-1 ring-line"
        onFocusIn={() => setInside(true)}
        onFocusOut={(event) => {
          if (!(event.relatedTarget instanceof Node && element?.contains(event.relatedTarget)))
            setInside(false)
        }}
        // The text keeps its focus and selection: the menu acts where the caret is.
        onMouseDown={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key !== "Escape" && event.key !== "Tab") return
          event.preventDefault()
          event.stopPropagation()
          setInside(false)
          props.editor.commands.focus()
        }}
      >
        <Menu
          entries={entries()}
          placement="bottom-end"
          onOpenChange={setMenuOpen}
          trigger={(trigger) => (
            <IconButton {...trigger} size="sm" icon={TableProperties} label={t`Table actions`} />
          )}
        />
      </div>
    </Portal>
  )
}
