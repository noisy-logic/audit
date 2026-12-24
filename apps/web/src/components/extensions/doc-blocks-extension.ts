/**
 * Component blocks in the doc editor: a code block whose language is `<component id>.<type>` of an
 * enabled component shows that component's block after it, and hides its source until the caret
 * enters it (as Mermaid diagrams do). Only decorations: the document, so the stored Markdown, is
 * the fence whatever happens. While the component is missing, turned off, loading or failed, the
 * source shows. A block's `onChange` replaces the fence's text in one transaction.
 */
import { Extension } from "@tiptap/core"
import type { Node as PmNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { knownComponents, onKnownComponentsChange } from "../../lib/extensions/enabled.ts"
import { blockComponent } from "./doc-block.tsx"
import { mountDocBlock, unmountDocBlock } from "./doc-block-portals.tsx"
import { knownWebState, loadComponentWeb, onWebStateChange } from "./loader.ts"

/** Plugin state: whether the editor has focus. */
const key = new PluginKey<boolean>("componentBlocks")
const REDRAW = "componentBlocksRedraw"

let nextPortal = 0

const holdsSelection = (state: EditorState, pos: number, node: PmNode) =>
  state.selection.from > pos && state.selection.to < pos + node.nodeSize

/** Replaces the text of the code block that ends at the widget's position. */
const replaceSource = (view: EditorView, getPos: () => number | undefined, source: string) => {
  const end = getPos()
  if (end === undefined || !view.editable) return
  const block = view.state.doc.resolve(end).nodeBefore
  if (block === null || block.type.name !== "codeBlock" || block.textContent === source) return
  const from = end - block.nodeSize + 1
  const tr = view.state.tr
  if (source === "") tr.delete(from, end - 1)
  else tr.replaceWith(from, end - 1, view.state.schema.text(source))
  view.dispatch(tr)
}

const blockWidget = (
  at: number,
  component: EnabledComponent,
  language: string,
  source: string,
  editable: boolean,
) =>
  Decoration.widget(
    at,
    (view, getPos) => {
      const element = document.createElement("div")
      element.className = "component-block my-2"
      element.contentEditable = "false"
      mountDocBlock(element, {
        portalKey: `component-block-${nextPortal++}`,
        language,
        source,
        editable,
        onChange: (next) => replaceSource(view, getPos, next),
      })
      return element
    },
    {
      side: 1,
      // Same component version, source and mode: ProseMirror keeps the mounted block.
      key: `component-block:${component.web}:${language}:${editable ? "rw" : "ro"}:${source}`,
      ignoreSelection: true,
      stopEvent: () => true,
      destroy: (node) => {
        if (node instanceof HTMLElement) unmountDocBlock(node)
      },
    },
  )

const decorate = (state: EditorState, focused: boolean, editable: boolean): DecorationSet => {
  const components = knownComponents()
  if (components.length === 0) return DecorationSet.empty
  const decorations: Decoration[] = []
  state.doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return !node.isTextblock
    const language = typeof node.attrs["language"] === "string" ? node.attrs["language"] : ""
    const component = blockComponent(components, language)
    if (component === null) return false
    const loaded = knownWebState(component)
    if (loaded.status === "loading") {
      // Decorations are computed during a view update: start the load after it.
      queueMicrotask(() => void loadComponentWeb(component).catch(() => undefined))
      return false
    }
    if (loaded.status === "failed") return false
    const end = pos + node.nodeSize
    if (!(focused && editable && holdsSelection(state, pos, node))) {
      decorations.push(Decoration.node(pos, end, { class: "hidden" }))
    }
    decorations.push(blockWidget(end, component, language, node.textContent, editable))
    return false
  })
  return DecorationSet.create(state.doc, decorations)
}

export const ComponentBlocks = Extension.create({
  name: "componentBlocks",
  addProseMirrorPlugins() {
    const { editor } = this
    const focusChanged = (view: EditorView, focused: boolean) => {
      if (key.getState(view.state) !== focused) view.dispatch(view.state.tr.setMeta(key, focused))
      return false
    }
    return [
      new Plugin<boolean>({
        key,
        state: {
          init: () => false,
          apply: (tr, focused) => (tr.getMeta(key) as boolean | undefined) ?? focused,
        },
        // Redraw when a component is turned on or off, or its module loads or fails.
        view: (view) => {
          const redraw = () => {
            if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(REDRAW, true))
          }
          const stopComponents = onKnownComponentsChange(redraw)
          const stopModules = onWebStateChange(redraw)
          return {
            destroy: () => {
              stopComponents()
              stopModules()
            },
          }
        },
        props: {
          decorations(state) {
            return decorate(state, key.getState(state) === true, editor.isEditable)
          },
          handleDOMEvents: {
            focus: (view) => focusChanged(view, true),
            blur: (view) => focusChanged(view, false),
          },
        },
      }),
    ]
  },
})
