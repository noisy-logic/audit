/**
 * The editor's node views: the same chips and cards the read-only renderer shows, inside the
 * editor, and the formula view that opens its TeX source to edit it.
 */
import type { EditorNodeViews } from "@audit/web-core/editor/extensions"
import { latexOf, leaveFormula, MATH_EDIT_EVENT } from "@audit/web-core/editor/math-nodes"
import { t } from "@lingui/core/macro"
import { createEffect, createSignal, Show, type JSX, type Owner } from "solid-js"
import { Dynamic } from "solid-js/web"
import { EmbedBlock, FileAttachmentCard, MathTex, TaskEmbedCard } from "./blocks.tsx"
import { MentionChip, WikilinkChip } from "./chips.tsx"
import { DragHandle, solidNodeView, type NodeViewProps } from "./node-view.tsx"
import { RichTextView } from "./rich-text-view.tsx"

const text = (props: NodeViewProps, name: string) => {
  const value: unknown = props.node.attrs[name]
  return typeof value === "string" ? value : ""
}

const nullable = (props: NodeViewProps, name: string) => text(props, name) || null

const MentionView = (props: NodeViewProps) => (
  <MentionChip id={text(props, "id")} type={text(props, "type")} label={text(props, "label")} />
)

const WikilinkView = (props: NodeViewProps) => (
  <WikilinkChip
    attrs={{
      targetType: text(props, "targetType") || "doc",
      targetId: nullable(props, "targetId"),
      anchor: nullable(props, "anchor"),
      alias: nullable(props, "alias"),
      title: text(props, "title"),
    }}
  />
)

/** A block card with the grip it is dragged by. */
const Block = (props: { readonly children: JSX.Element }) => (
  <div class="flex items-center gap-1" contentEditable={false}>
    <DragHandle label={t`Drag to move`} />
    <div class="min-w-0 flex-1">{props.children}</div>
  </div>
)

const TaskEmbedView = (props: NodeViewProps) => (
  <Block>
    <TaskEmbedCard taskId={text(props, "taskId")} />
  </Block>
)

const FileAttachmentView = (props: NodeViewProps) => (
  <Block>
    <FileAttachmentCard
      fileId={text(props, "fileId")}
      name={text(props, "name")}
      size={Number(props.node.attrs["size"]) || 0}
    />
  </Block>
)

const EmbedView = (props: NodeViewProps) => (
  <Block>
    <EmbedBlock
      targetType={text(props, "targetType") || "doc"}
      targetId={nullable(props, "targetId")}
      anchor={nullable(props, "anchor")}
      title={text(props, "title")}
      renderDoc={(doc) => <RichTextView doc={doc} />}
    />
  </Block>
)

/**
 * A formula: KaTeX output that opens its TeX source on click, or Enter while selected. The source
 * commits on Enter (inline), Ctrl/⌘+Enter (display) or when focus leaves; Escape cancels; an empty
 * source removes the formula. Read-only editors only render.
 */
const MathView = (props: NodeViewProps & { readonly display: boolean }) => {
  const latex = () => latexOf(props.node)
  const [editing, setEditing] = createSignal(latex() === "" && props.editor.isEditable)
  const [draft, setDraft] = createSignal(latex())
  let field: HTMLInputElement | HTMLTextAreaElement | undefined
  // Committing gives focus back to the editor, which blurs the field: finish only once.
  let open = editing()
  const start = () => {
    if (!props.editor.isEditable) return
    open = true
    setDraft(latex())
    setEditing(true)
  }
  const finish = (value: string | null) => {
    if (!open) return
    open = false
    setEditing(false)
    const next = value ?? latex()
    if (next.trim() === "") {
      props.deleteNode()
      props.editor.commands.focus()
      return
    }
    if (next !== latex()) props.updateAttributes({ latex: next })
    leaveFormula(props.editor, props.getPos(), props.node.nodeSize)
  }
  createEffect(() => {
    if (editing()) queueMicrotask(() => field?.focus())
  })
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      finish(latex() === "" ? "" : null)
    } else if (event.key === "Enter" && (!props.display || event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      finish(field?.value ?? latex())
    }
  }
  const tag = () => (props.display ? "div" : "span")
  return (
    <Dynamic
      component={tag()}
      ref={(element: HTMLElement) => element.addEventListener(MATH_EDIT_EVENT, start)}
      data-math-view=""
      class={props.selected ? "math-view math-view-selected" : "math-view"}
    >
      <Show
        when={editing()}
        fallback={
          <Dynamic
            component={tag()}
            contentEditable={false}
            onClick={start}
            title={props.editable ? t`Click to edit the formula` : undefined}
          >
            <MathTex latex={latex()} display={props.display} />
          </Dynamic>
        }
      >
        <Dynamic component={tag()} class="math-editor" contentEditable={false}>
          <Show
            when={props.display}
            fallback={
              <input
                ref={(element) => (field = element)}
                aria-label={t`Formula (TeX)`}
                class="math-source-input"
                value={latex()}
                spellcheck={false}
                size={Math.max(draft().length, 4)}
                onInput={(event) => setDraft(event.currentTarget.value)}
                onKeyDown={onKeyDown}
                onBlur={() => finish(field?.value ?? latex())}
              />
            }
          >
            <textarea
              ref={(element) => (field = element)}
              aria-label={t`Formula (TeX)`}
              class="math-source-input"
              value={latex()}
              spellcheck={false}
              rows={Math.min(Math.max(draft().split("\n").length, 2), 12)}
              onInput={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={onKeyDown}
              onBlur={() => finish(field?.value ?? latex())}
            />
            <Show when={draft().trim() !== ""}>
              <MathTex latex={draft()} display />
            </Show>
          </Show>
        </Dynamic>
      </Show>
    </Dynamic>
  )
}

/** The node views of one editor, reading the contexts of `owner`. */
export const editorNodeViews = (owner: Owner | null): Partial<EditorNodeViews> => ({
  mention: solidNodeView(MentionView, { owner }),
  wikilink: solidNodeView(WikilinkView, { owner }),
  taskEmbed: solidNodeView(TaskEmbedView, { owner }),
  fileAttachment: solidNodeView(FileAttachmentView, { owner }),
  embed: solidNodeView(EmbedView, { owner }),
  mathInline: solidNodeView((props) => <MathView {...props} display={false} />, { owner }),
  mathBlock: solidNodeView((props) => <MathView {...props} display />, { owner }),
})
