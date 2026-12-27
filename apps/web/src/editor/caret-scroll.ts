/**
 * ProseMirror brings the caret into view after every key by measuring where it is, which lays out
 * the whole text first: in a 5,000-word doc the largest part of a keystroke. Which top-level
 * blocks are well inside the view is known from an IntersectionObserver instead, at no layout:
 * while the caret's block is one of them there is nothing to scroll, and ProseMirror measures only
 * when the caret is near an edge or in a block not seen yet.
 */
import { Extension } from "@tiptap/core"
import { Plugin } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"

/** Room kept between the caret's block and the view's edges: a line wrapping below stays seen. */
const EDGE = "-48px 0px"

/** The nearest ancestor that scrolls, as the observer's root; `null`: the page itself. */
const scrollerOf = (element: HTMLElement): HTMLElement | null => {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at)
    if (overflowY === "auto" || overflowY === "scroll") return at
  }
  return null
}

export const CaretScroll = Extension.create({
  name: "caretScroll",
  addProseMirrorPlugins() {
    const inView = new WeakSet<Element>()
    const watched = new WeakSet<Element>()
    let observer: IntersectionObserver | undefined
    const watch = (view: EditorView, block: Element) => {
      observer ??= new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.intersectionRatio === 1) inView.add(entry.target)
            else inView.delete(entry.target)
            // A block the text no longer holds is not followed any further.
            if (!entry.target.isConnected) {
              observer?.unobserve(entry.target)
              watched.delete(entry.target)
            }
          }
        },
        { root: scrollerOf(view.dom), rootMargin: EDGE, threshold: 1 },
      )
      watched.add(block)
      observer.observe(block)
    }
    return [
      new Plugin({
        view: () => ({ destroy: () => observer?.disconnect() }),
        props: {
          handleScrollToSelection: (view) => {
            const { $head } = view.state.selection
            if ($head.depth === 0) return false
            const block = view.nodeDOM($head.before(1))
            if (!(block instanceof Element)) return false
            if (inView.has(block)) return true
            if (!watched.has(block)) watch(view, block)
            return false
          },
        },
      }),
    ]
  },
})
