/**
 * Component blocks in the doc editor: a code block whose language is `<component id>.<type>` of an
 * enabled component shows that component's block after it, and hides its source while the caret is
 * outside it. Unlike Mermaid diagrams, focus does not matter: a click into the block (a button, a
 * field) must not move the layout under the pointer. Only decorations: the document, so the stored
 * Markdown, is the fence whatever happens. While the component is missing, turned off, loading or
 * failed, the source shows. A block's `onChange` replaces the fence's text in one transaction; the
 * block stays mounted (its focus and state kept) and receives the new source.
 *
 * The interface renders the blocks: it loads the component's web module and mounts the block into
 * the element the editor gives it (`ComponentBlockHost`).
 */
import { Extension } from "@tiptap/core"
import type { Node as PmNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type EditorState, type Selection } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { knownComponents, onKnownComponentsChange } from "../extensions/known.ts"

/** What a mounted block shows. */
export interface DocBlockMount {
  readonly language: string
  readonly source: string
  readonly editable: boolean
  /** Replaces the fence's text; does nothing while the editor is read-only. */
  readonly onChange: (source: string) => void
}

/** Where a component's web module is: still loading, ready to render, or failed. */
export type WebStatus = "loading" | "ready" | "failed"

/** What the interface provides: its component module loader and its renderer. */
export interface ComponentBlockHost {
  /** The state already known for a component's module, without starting a load. */
  readonly webStatus: (component: EnabledComponent) => WebStatus
  /** Starts loading a component's module (once; a failed load is retried). */
  readonly loadWeb: (component: EnabledComponent) => void
  /** Called whenever a module finishes loading or fails; returns the unsubscribe. */
  readonly onWebChange: (listener: () => void) => () => void
  /** Renders the block into `element`, or updates the one already there, keeping its state. */
  readonly mount: (element: HTMLElement, block: DocBlockMount) => void
  readonly unmount: (element: HTMLElement) => void
}

/** The component and block type a fence language names, or `null` for an ordinary language. */
export const parseBlockLanguage = (
  language: string,
): { readonly componentId: string; readonly type: string } | null => {
  const match = /^([a-z][a-z0-9-]{0,39})\.([A-Za-z0-9_-]{1,64})$/.exec(language)
  return match === null ? null : { componentId: match[1] ?? "", type: match[2] ?? "" }
}

/** The enabled component that renders blocks of `language`, if any. */
export const blockComponent = (
  components: ReadonlyArray<EnabledComponent>,
  language: string,
): EnabledComponent | null => {
  const parsed = parseBlockLanguage(language)
  if (parsed === null) return null
  const component = components.find((candidate) => candidate.id === parsed.componentId)
  const declared = component?.contributes.docBlocks?.some((block) => block.type === parsed.type)
  return component !== undefined && declared === true ? component : null
}

const key = new PluginKey("componentBlocks")
const REDRAW = "componentBlocksRedraw"

/** A code block a loaded component renders. */
interface Block {
  readonly pos: number
  readonly node: PmNode
  readonly component: EnabledComponent
  readonly language: string
}

/** A mounted block's element and what it last showed. */
interface Mounted {
  readonly element: HTMLElement
  shown: DocBlockMount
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

/** The editor extension drawing component blocks through `host`. */
export const createComponentBlocks = (host: ComponentBlockHost) => {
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
      const status = host.webStatus(component)
      if (status === "loading") {
        // Decorations are computed during a view update: start the load after it.
        queueMicrotask(() => host.loadWeb(component))
        return false
      }
      if (status === "ready") blocks.push({ pos, node, component, language })
      return false
    })
    return blocks
  }

  return Extension.create({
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

      const show = (entry: Mounted, next: DocBlockMount) => {
        const { shown } = entry
        if (
          shown.language === next.language &&
          shown.source === next.source &&
          shown.editable === next.editable
        ) {
          return
        }
        entry.shown = next
        host.mount(entry.element, next)
      }

      const widget = (at: number, widgetKey: string, block: Block, editable: boolean) =>
        Decoration.widget(
          at,
          (view, getPos) => {
            const element = document.createElement("div")
            element.className = "component-block"
            element.contentEditable = "false"
            const shown: DocBlockMount = {
              language: block.language,
              source: block.node.textContent,
              editable,
              onChange: (next) => replaceSource(view, getPos, next),
            }
            mounted.set(widgetKey, { element, shown })
            host.mount(element, shown)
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
              host.unmount(node)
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
            show(live, {
              ...live.shown,
              language: block.language,
              source: block.node.textContent,
              editable,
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
            const stopModules = host.onWebChange(redraw)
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
}
