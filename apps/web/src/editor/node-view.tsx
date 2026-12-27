/**
 * Node views written as Solid components. The view's component runs under the owner the editor
 * was created in, so it reads the app's contexts (queries, router); it gets the node, its selection
 * state and decorations as reactive props and is disposed with the view. A node with content gets
 * `props.content`, the element ProseMirror fills, to place where the content goes. A draggable node
 * is dragged by any element inside it marked `data-drag-handle` (`DragHandle`).
 *
 * A leaf's view is its own `Suspense` boundary: a view reading data still on its way (a chip's
 * target, an embed) suspends only itself. Without it the boundary around the editor took the whole
 * editor off the page, and with it the focus and the keys typed next. A view with content gets
 * none: its fallback would take the content ProseMirror draws off the page.
 */
import {
  NodeView,
  type Editor,
  type NodeViewRenderer,
  type NodeViewRendererOptions,
} from "@tiptap/core"
import type { Node as PmNode } from "@tiptap/pm/model"
import type { Decoration, DecorationSource } from "@tiptap/pm/view"
import GripVertical from "lucide-solid/icons/grip-vertical"
import {
  createComponent,
  createRoot,
  createSignal,
  Suspense,
  type Component,
  type Owner,
  type Setter,
} from "solid-js"
import { insert } from "solid-js/web"

/** What a node view component receives; every field but `editor` follows the view. */
export interface NodeViewProps {
  readonly editor: Editor
  readonly node: PmNode
  /** The node is selected as a whole (a NodeSelection on it). */
  readonly selected: boolean
  readonly decorations: ReadonlyArray<Decoration>
  /** Whether the editor can be written now. */
  readonly editable: boolean
  /** The element ProseMirror renders the node's content into; `null` for leaves. */
  readonly content: HTMLElement | null
  readonly getPos: () => number | undefined
  readonly updateAttributes: (attributes: Record<string, unknown>) => void
  readonly deleteNode: () => void
}

export interface SolidNodeViewOptions {
  /** The owner whose contexts the view reads: where the editor was created. */
  readonly owner: Owner | null
  /** The wrapper's tag; `span` for inline nodes, `div` otherwise. */
  readonly as?: string
  readonly className?: string
  /** The tag of the content element, for nodes with content. */
  readonly contentAs?: string
}

class SolidNodeView extends NodeView<
  Component<NodeViewProps>,
  Editor,
  NodeViewRendererOptions & SolidNodeViewOptions
> {
  // Set by `mount`, which the base constructor calls: declared only, so no field initialiser
  // runs after it and wipes them.
  declare private root: HTMLElement
  declare private content: HTMLElement | null
  declare private dispose: () => void
  declare private setNode: Setter<PmNode>
  declare private setSelected: Setter<boolean>
  declare private setDecorations: Setter<ReadonlyArray<Decoration>>
  declare private stopEditable: () => void

  override mount() {
    const inline = this.node.isInline
    this.root = document.createElement(this.options.as ?? (inline ? "span" : "div"))
    this.root.dataset["nodeViewWrapper"] = ""
    if (this.options.className !== undefined) this.root.className = this.options.className
    this.content = null
    if (!this.node.isLeaf) {
      this.content = document.createElement(this.options.contentAs ?? (inline ? "span" : "div"))
      this.content.dataset["nodeViewContent"] = ""
      this.content.style.whiteSpace = "inherit"
    }
    if (this.node.type.spec.draggable === true) {
      this.root.addEventListener("dragstart", (event) => this.onDragStart(event))
    }
    const [node, setNode] = createSignal(this.node, { equals: false })
    const [selected, setSelected] = createSignal(false)
    const [decorations, setDecorations] = createSignal<ReadonlyArray<Decoration>>(this.decorations)
    const [editable, setEditable] = createSignal(this.editor.isEditable)
    const syncEditable = () => setEditable(this.editor.isEditable)
    this.editor.on("update", syncEditable)
    this.editor.on("transaction", syncEditable)
    this.stopEditable = () => {
      this.editor.off("update", syncEditable)
      this.editor.off("transaction", syncEditable)
    }
    this.setNode = setNode
    this.setSelected = setSelected
    this.setDecorations = setDecorations
    const props: NodeViewProps = {
      editor: this.editor,
      get node() {
        return node()
      },
      get selected() {
        return selected()
      },
      get decorations() {
        return decorations()
      },
      get editable() {
        return editable()
      },
      content: this.content,
      getPos: () => this.getPos(),
      updateAttributes: (attributes) => {
        const pos = this.getPos()
        if (pos === undefined) return
        this.editor.view.dispatch(
          this.editor.state.tr.setNodeMarkup(pos, undefined, { ...node().attrs, ...attributes }),
        )
      },
      deleteNode: () => {
        const pos = this.getPos()
        if (pos === undefined) return
        this.editor.view.dispatch(this.editor.state.tr.delete(pos, pos + node().nodeSize))
      },
    }
    this.dispose = createRoot((dispose) => {
      const view = () => createComponent(this.component, props)
      insert(this.root, () =>
        this.content === null
          ? createComponent(Suspense, {
              get children() {
                return view()
              },
            })
          : view(),
      )
      return dispose
    }, this.options.owner ?? undefined)
  }

  override get dom(): HTMLElement {
    return this.root
  }

  override get contentDOM(): HTMLElement | null {
    return this.content
  }

  update(node: PmNode, decorations: ReadonlyArray<Decoration>, inner: DecorationSource): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    this.decorations = decorations as typeof this.decorations
    this.innerDecorations = inner
    this.setNode(node)
    this.setDecorations(decorations)
    return true
  }

  selectNode() {
    this.setSelected(true)
    this.root.classList.add("ProseMirror-selectednode")
  }

  deselectNode() {
    this.setSelected(false)
    this.root.classList.remove("ProseMirror-selectednode")
  }

  destroy() {
    this.stopEditable()
    this.dispose()
  }
}

/** A TipTap node view drawn by `component`. */
export const solidNodeView =
  (component: Component<NodeViewProps>, options: SolidNodeViewOptions): NodeViewRenderer =>
  (props) =>
    new SolidNodeView(component, props, options)

/**
 * The grip a draggable block is moved by. Shown while editing; a pointer drag moves the block,
 * and the keyboard moves it with Alt+↑ and Alt+↓ (the Obsidian keys), so the grip is not a stop.
 */
export const DragHandle = (props: { readonly label: string }) => (
  <span
    data-drag-handle=""
    draggable="true"
    contentEditable={false}
    title={props.label}
    class="drag-handle"
  >
    <GripVertical size={14} aria-hidden="true" />
  </span>
)
