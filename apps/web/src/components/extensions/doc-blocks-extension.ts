/**
 * Component blocks in the doc editor: a code block whose language is `<component id>.<type>` of an
 * enabled component shows that component's block after it, and hides its source while the caret is
 * outside it. Unlike Mermaid diagrams, focus does not matter: a click into the block (a button, a
 * field) must not move the layout under the pointer. Only decorations: the document, so the stored Markdown, is
 * the fence whatever happens. While the component is missing, turned off, loading or failed, the
 * source shows. A block's `onChange` replaces the fence's text in one transaction; the block stays
 * mounted (its focus and state kept) and receives the new source.
 */
import { Extension } from "@tiptap/core"
import type { Node as PmNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type EditorState, type Selection } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { knownComponents, onKnownComponentsChange } from "@audit/web-core/extensions/known"
import { blockComponent } from "./doc-block.tsx"
import { mountDocBlock, unmountDocBlock } from "./doc-block-portals.tsx"
import { knownWebState, loadComponentWeb, onWebStateChange } from "./loader.ts"

const key = new PluginKey("componentBlocks")
const REDRAW = "componentBlocksRedraw"

let nextPortal = 0

/** A code block a loaded component renders. */
interface Block {
  readonly pos: number
  readonly node: PmNode
  readonly component: EnabledComponent
  readonly language: string
}

/** A mounted block's element and what its portal keeps across source changes. */
interface Mounted {
  readonly element: HTMLElement
  readonly portalKey: string
  readonly onChange: (source: string) => void
}

const holdsSelection = (selection: Selection, pos: number, node: PmNode) =>
  selection.from > pos && selection.to < pos + node.nodeSize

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

/** The blocks of `doc` whose component has loaded; starts loading the ones still to load. */
const findBlocks = (
  doc: PmNode,
  components: ReadonlyArray<EnabledComponent>,
): ReadonlyArray<Block> => {
  const blocks: Block[] = []
  doc.descendants((node, pos) => {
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
    if (loaded.status !== "failed") blocks.push({ pos, node, component, language })
    return false
  })
  return blocks
}

export const ComponentBlocks = Extension.create({
  name: "componentBlocks",
  addProseMirrorPlugins() {
    const { editor } = this
    // Bumped when the enabled components or their modules change, which the doc does not show.
    let version = 0
    let found: { doc: PmNode; version: number; blocks: ReadonlyArray<Block> } | undefined
    let drawn:
      | {
          blocks: ReadonlyArray<Block>
          selection: Selection
          editable: boolean
          set: DecorationSet
        }
      | undefined
    // By widget key: one per block, so a kept widget's block gets the new source in place.
    const mounted = new Map<string, Mounted>()

    const widget = (at: number, widgetKey: string, block: Block, editable: boolean) =>
      Decoration.widget(
        at,
        (view, getPos) => {
          const element = document.createElement("div")
          element.className = "component-block my-2"
          element.contentEditable = "false"
          const entry: Mounted = {
            element,
            portalKey: `component-block-${nextPortal++}`,
            onChange: (next) => replaceSource(view, getPos, next),
          }
          mounted.set(widgetKey, entry)
          mountDocBlock(element, {
            portalKey: entry.portalKey,
            language: block.language,
            source: block.node.textContent,
            editable,
            onChange: entry.onChange,
          })
          return element
        },
        {
          side: 1,
          // Not the source: an edit keeps the mounted block, which then gets the new source.
          key: widgetKey,
          ignoreSelection: true,
          stopEvent: () => true,
          destroy: (node) => {
            if (!(node instanceof HTMLElement)) return
            if (mounted.get(widgetKey)?.element === node) mounted.delete(widgetKey)
            unmountDocBlock(node)
          },
        },
      )

    const decorate = (state: EditorState): DecorationSet => {
      const components = knownComponents()
      // No enabled component draws doc blocks: nothing to look for.
      if (!components.some((component) => (component.contributes.docBlocks?.length ?? 0) > 0)) {
        return DecorationSet.empty
      }
      if (found?.doc !== state.doc || found.version !== version) {
        found = { doc: state.doc, version, blocks: findBlocks(state.doc, components) }
      }
      const editable = editor.isEditable
      if (
        drawn !== undefined &&
        drawn.blocks === found.blocks &&
        drawn.editable === editable &&
        drawn.selection.eq(state.selection)
      ) {
        return drawn.set
      }
      const decorations: Decoration[] = []
      const seen = new Map<string, number>()
      for (const block of found.blocks) {
        const end = block.pos + block.node.nodeSize
        if (!(editable && holdsSelection(state.selection, block.pos, block.node))) {
          decorations.push(Decoration.node(block.pos, end, { class: "hidden" }))
        }
        // Same component version, language and mode, and the nth such block: the same widget.
        const base = `component-block:${block.component.web}:${block.language}:${editable ? "rw" : "ro"}`
        const nth = seen.get(base) ?? 0
        seen.set(base, nth + 1)
        const widgetKey = `${base}:${nth}`
        const live = mounted.get(widgetKey)
        if (live !== undefined) {
          mountDocBlock(live.element, {
            portalKey: live.portalKey,
            language: block.language,
            source: block.node.textContent,
            editable,
            onChange: live.onChange,
          })
        }
        decorations.push(widget(end, widgetKey, block, editable))
      }
      const set = DecorationSet.create(state.doc, decorations)
      drawn = { blocks: found.blocks, selection: state.selection, editable, set }
      return set
    }

    return [
      new Plugin({
        key,
        // Redraw when a component is turned on or off, or its module loads or fails.
        view: (view) => {
          const redraw = () => {
            version++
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
        props: { decorations: decorate },
      }),
    ]
  },
})
