import { useEffect, useState, type ComponentType } from "react"
import { useLingui } from "@lingui/react/macro"
import { Toolbar } from "@audit/ui/toolbar.tsx"
import { useEditorState } from "@tiptap/react"
import type { Editor } from "@tiptap/core"
import {
  Bold,
  Brackets,
  CheckSquare,
  Hash,
  Heading,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Keyboard,
  List,
  Redo2,
  Undo2,
} from "lucide-react"
import { toggleCheckbox } from "@audit/web-core/editor/obsidian-keys"

/** Space the on-screen keyboard takes at the bottom of the layout viewport, in px. */
const useKeyboardInset = () => {
  const [inset, setInset] = useState(0)
  useEffect(() => {
    const viewport = window.visualViewport
    if (viewport === null) return
    const update = () =>
      setInset(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop))
    update()
    viewport.addEventListener("resize", update)
    viewport.addEventListener("scroll", update)
    return () => {
      viewport.removeEventListener("resize", update)
      viewport.removeEventListener("scroll", update)
    }
  }, [])
  return inset
}

interface ToolbarAction {
  readonly id: string
  readonly label: string
  readonly icon: ComponentType<{ className?: string; "aria-hidden"?: "true" }>
  readonly run: () => void
  readonly active?: boolean
  readonly disabled?: boolean
}

/**
 * The formatting bar above a phone's keyboard, as in Obsidian mobile: undo and redo, links and
 * tags, lists and checkboxes, bold, italic, headings, indenting, and hiding the keyboard. Shown
 * while the note's text has focus.
 */
export const MobileToolbar = ({ editor }: { readonly editor: Editor }) => {
  const { t } = useLingui()
  const inset = useKeyboardInset()
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      focused: current.isFocused,
      editable: current.isEditable,
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      canUndo: current.can().undo(),
      canRedo: current.can().redo(),
    }),
  })
  if (state === null || !state.focused || !state.editable) return null
  const chain = () => editor.chain().focus()
  const actions: ReadonlyArray<ToolbarAction> = [
    {
      id: "undo",
      label: t`Undo`,
      icon: Undo2,
      run: () => chain().undo().run(),
      disabled: !state.canUndo,
    },
    {
      id: "redo",
      label: t`Redo`,
      icon: Redo2,
      run: () => chain().redo().run(),
      disabled: !state.canRedo,
    },
    {
      id: "link",
      label: t`Link to a doc`,
      icon: Brackets,
      run: () => chain().insertContent("[[").run(),
    },
    { id: "tag", label: t`Add a tag`, icon: Hash, run: () => chain().insertContent("#").run() },
    {
      id: "checklist",
      label: t`Toggle checkbox`,
      icon: CheckSquare,
      run: () => toggleCheckbox(editor),
    },
    {
      id: "list",
      label: t`Bulleted list`,
      icon: List,
      run: () => chain().toggleBulletList().run(),
    },
    {
      id: "bold",
      label: t`Bold`,
      icon: Bold,
      run: () => chain().toggleBold().run(),
      active: state.bold,
    },
    {
      id: "italic",
      label: t`Italic`,
      icon: Italic,
      run: () => chain().toggleItalic().run(),
      active: state.italic,
    },
    {
      id: "heading",
      label: t`Heading`,
      icon: Heading,
      run: () => chain().toggleHeading({ level: 2 }).run(),
    },
    {
      id: "indent",
      label: t`Indent`,
      icon: IndentIncrease,
      run: () => {
        if (!chain().sinkListItem("listItem").run()) chain().sinkListItem("taskItem").run()
      },
    },
    {
      id: "outdent",
      label: t`Unindent`,
      icon: IndentDecrease,
      run: () => {
        if (!chain().liftListItem("listItem").run()) chain().liftListItem("taskItem").run()
      },
    },
  ]
  return (
    <Toolbar
      aria-label={t`Formatting`}
      style={inset > 0 ? { bottom: inset } : undefined}
      // Above the on-screen keyboard while it is open; otherwise at the foot of the note, above
      // the status bar, so the phone tab bar never covers it.
      className={`${inset > 0 ? "fixed inset-x-0 z-40" : "shrink-0"} flex items-center gap-0.5 overflow-x-auto border-t border-hairline bg-elevated px-1 py-1 shadow-[0_-2px_8px_rgb(0_0_0/0.06)] md:hidden`}
      // Taps must not take focus from the text, or the keyboard would close.
      onPointerDown={(event) => event.preventDefault()}
    >
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          aria-label={action.label}
          aria-pressed={action.active}
          disabled={action.disabled}
          onClick={action.run}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-fg-muted aria-pressed:bg-tint aria-pressed:text-fg-strong disabled:opacity-40"
        >
          <action.icon aria-hidden="true" className="size-5" />
        </button>
      ))}
      <button
        type="button"
        aria-label={t`Hide keyboard`}
        onClick={() => editor.commands.blur()}
        className="ms-auto inline-flex size-11 shrink-0 items-center justify-center rounded-md text-fg-muted"
      >
        <Keyboard aria-hidden="true" className="size-5" />
      </button>
    </Toolbar>
  )
}
