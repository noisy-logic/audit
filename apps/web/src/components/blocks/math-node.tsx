import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react"
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react"
import { useLingui } from "@lingui/react/macro"
import { latexOf, leaveFormula, MATH_EDIT_EVENT } from "@audit/web-core/editor/math-nodes"
import { MathTex } from "./math.tsx"

/**
 * The editor's view of a formula: KaTeX output that opens its TeX source on click (or Enter when
 * selected). The source commits on Enter (inline), ⌘/Ctrl+Enter (display) or when focus leaves;
 * Escape cancels; committing an empty source removes the formula. Read-only editors only render.
 */
const MathView = (props: NodeViewProps & { readonly display: boolean }) => {
  const { t } = useLingui()
  const { node, editor, getPos, selected, updateAttributes, deleteNode, display } = props
  const latex = latexOf(node)
  const [editing, setEditing] = useState(latex === "" && editor.isEditable)
  /** The source as typed, for the live preview of display math. */
  const [draft, setDraft] = useState(latex)
  const wrapper = useRef<HTMLElement>(null)
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  // Committing moves focus back to the editor, which blurs the field: finish only once.
  const open = useRef(editing)

  const start = () => {
    if (!editor.isEditable) return
    open.current = true
    setDraft(latex)
    setEditing(true)
  }

  useEffect(() => {
    const element = wrapper.current
    if (element === null) return
    element.addEventListener(MATH_EDIT_EVENT, start)
    return () => element.removeEventListener(MATH_EDIT_EVENT, start)
  })

  useEffect(() => {
    if (editing) field.current?.focus()
  }, [editing])

  /** Saves `value`, or keeps the stored source when `null`. */
  const finish = (value: string | null) => {
    if (!open.current) return
    open.current = false
    setEditing(false)
    const next = value ?? latex
    if (next.trim() === "") {
      deleteNode()
      editor.commands.focus()
      return
    }
    if (next !== latex) updateAttributes({ latex: next })
    leaveFormula(editor, getPos(), node.nodeSize)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault()
      finish(latex === "" ? "" : null)
    } else if (event.key === "Enter" && (!display || event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      finish(field.current?.value ?? latex)
    }
  }

  // Uncontrolled: the field owns its text; `draft` only feeds the preview and the field's size.
  const fieldProps = {
    ref: field,
    "aria-label": t`Formula (TeX)`,
    className: "math-source-input",
    defaultValue: latex,
    spellCheck: false,
    onInput: (event: FormEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setDraft(event.currentTarget.value),
    onKeyDown,
    onBlur: () => finish(field.current?.value ?? latex),
  }
  const Tag = display ? "div" : "span"
  return (
    <NodeViewWrapper
      as={Tag}
      ref={wrapper}
      data-math-view=""
      className={`math-view${selected ? " math-view-selected" : ""}`}
    >
      {editing ? (
        <Tag className="math-editor" contentEditable={false}>
          {display ? (
            <>
              <textarea
                {...fieldProps}
                rows={Math.min(Math.max(draft.split("\n").length, 2), 12)}
              />
              {draft.trim() === "" ? null : <MathTex latex={draft} display />}
            </>
          ) : (
            <input {...fieldProps} size={Math.max(draft.length, 4)} />
          )}
        </Tag>
      ) : (
        <Tag
          contentEditable={false}
          onClick={start}
          {...(editor.isEditable ? { title: t`Click to edit the formula` } : {})}
        >
          <MathTex latex={latex} display={display} />
        </Tag>
      )}
    </NodeViewWrapper>
  )
}

const InlineView = (props: NodeViewProps) => <MathView {...props} display={false} />
const BlockView = (props: NodeViewProps) => <MathView {...props} display />

/** The formulas' React views, for `mathNodes`. */
export const mathNodeViews = {
  inline: ReactNodeViewRenderer(InlineView),
  block: ReactNodeViewRenderer(BlockView),
}
