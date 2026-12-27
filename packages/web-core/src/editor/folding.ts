import { Extension, type Editor } from "@tiptap/core"
import { t } from "@lingui/core/macro"
import type { Node as PmNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import { isMacPlatform } from "../platform.ts"
import { changedRanges, type Span } from "./changed-ranges.ts"

/**
 * Fold state of one document for one person: block key → folded. Kept in this browser's
 * localStorage under a key naming both, never in the shared Yjs document, so folding a section
 * changes nothing for anyone else.
 */
export type Folds = Readonly<Record<string, boolean>>

export const readFolds = (storageKey: string | null): Folds => {
  if (storageKey === null || typeof localStorage === "undefined") return {}
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}")
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    )
  } catch {
    return {}
  }
}

const writeFolds = (storageKey: string | null, folds: Folds) => {
  if (storageKey === null || typeof localStorage === "undefined") return
  if (Object.keys(folds).length === 0) localStorage.removeItem(storageKey)
  else localStorage.setItem(storageKey, JSON.stringify(folds))
}

/**
 * The key a foldable block is remembered by: its block id when it has one; otherwise a heading's
 * level and text (stable across edits elsewhere), or a callout's position among callouts.
 */
const foldKeyOf = (node: PmNode, index: number): string => {
  const id: unknown = node.attrs["id"]
  if (typeof id === "string" && id !== "") return id
  if (node.type.name === "heading") return `h${String(node.attrs["level"])}:${node.textContent}`
  return `callout:${index}`
}

interface Foldable {
  readonly key: string
  readonly pos: number
  readonly node: PmNode
}

/** Foldable callouts (anywhere) and headings (top level), in document order. */
const foldables = (doc: PmNode): Foldable[] => {
  const found: Foldable[] = []
  let callouts = 0
  doc.descendants((node, pos, parent) => {
    if (node.type.name === "callout" && node.attrs["foldable"] === true) {
      found.push({ key: foldKeyOf(node, callouts), pos, node })
      callouts += 1
    } else if (node.type.name === "heading" && parent === doc) {
      found.push({ key: foldKeyOf(node, 0), pos, node })
    }
    return !node.isTextblock
  })
  return found
}

/** Whether a block is folded: the person's own choice, else the callout's stored default. */
const isFolded = (folds: Folds, block: Foldable) =>
  folds[block.key] ?? (block.node.type.name === "callout" && block.node.attrs["folded"] === true)

interface FoldState {
  readonly folds: Folds
  readonly decorations: DecorationSet
}

const key = new PluginKey<FoldState>("folding")

/**
 * Editing, the toggles are out of the tab order: Tab stays with the text, and the fold shortcuts
 * reach the section the caret is in. Reading, there is no caret, so Tab reaches them.
 */
const toggleTabIndex = (view: EditorView) => (view.editable ? -1 : 0)

/**
 * Reading, a heading's toggle is anchored beside its heading. Writing, it is not: an anchored
 * element made every keystroke lay the whole text out three times, so the styles place it from the
 * flow instead (`rich-text.css`).
 */
const placeGutter = (button: HTMLElement, editable: boolean) => {
  if (editable) button.style.removeProperty("position-anchor")
  else button.style.setProperty("position-anchor", button.dataset["anchor"] ?? null)
}

const toggleLabel = (folded: boolean, label: string) =>
  folded ? t`Unfold ${label}` : t`Fold ${label}`

const toggleButton = (view: EditorView, blockKey: string, folded: boolean, label: string) => {
  const button = document.createElement("button")
  button.type = "button"
  button.className = "fold-toggle"
  button.contentEditable = "false"
  button.tabIndex = toggleTabIndex(view)
  button.dataset["foldKey"] = blockKey
  if (folded) button.dataset["folded"] = ""
  button.setAttribute("aria-expanded", String(!folded))
  button.setAttribute("aria-label", toggleLabel(folded, label))
  button.addEventListener("mousedown", (event) => event.preventDefault())
  button.addEventListener("click", () => setFold(view, blockKey, !folded))
  return button
}

const labelOf = (node: PmNode): string => {
  const title: unknown = node.attrs["title"]
  if (node.type.name === "callout") {
    return typeof title === "string" && title !== "" ? title : String(node.attrs["type"])
  }
  return node.textContent
}

/**
 * A heading's toggle is a widget just before the heading, not inside it: a button in the heading
 * would join its accessible name ("Fold Risks Risks"). CSS anchors it in the gutter beside its
 * heading by a per-heading anchor name. A callout's toggle stays inside the callout (an `aside`
 * takes no name from its content).
 */
const decorate = (doc: PmNode, folds: Folds): DecorationSet => {
  const decorations: Decoration[] = []
  const blocks = foldables(doc)
  // The end of the folded heading section being walked: headings inside it show no toggle.
  let hiddenUntil = 0
  let headings = 0
  for (const block of blocks) {
    const folded = isFolded(folds, block)
    const { pos, node } = block
    const label = labelOf(node)
    const isHeading = node.type.name === "heading"
    const anchor = `--fold-${String(headings)}`
    if (isHeading) headings += 1
    // Not the label: typing in a heading keeps its toggle, whose name the plugin view renames.
    const toggleKey = `fold:${block.key}:${folded ? 1 : 0}`
    if (!isHeading) {
      decorations.push(
        Decoration.widget(pos + 1, (view) => toggleButton(view, block.key, folded, label), {
          side: -1,
          key: toggleKey,
          ignoreSelection: true,
          stopEvent: () => true,
        }),
      )
    } else if (pos >= hiddenUntil) {
      decorations.push(
        Decoration.widget(
          pos,
          (view) => {
            const button = toggleButton(view, block.key, folded, label)
            button.classList.add("fold-gutter")
            button.dataset["anchor"] = anchor
            placeGutter(button, view.editable)
            return button
          },
          { side: 1, key: `${toggleKey}:${anchor}`, ignoreSelection: true, stopEvent: () => true },
        ),
      )
    }
    decorations.push(
      Decoration.node(pos, pos + node.nodeSize, {
        "data-fold": folded ? "closed" : "open",
        ...(isHeading ? { style: `anchor-name: ${anchor}` } : {}),
      }),
    )
    if (!folded || !isHeading) continue
    // A folded heading hides every block after it up to the next heading of its level or higher.
    const end = sectionEnd(doc, block)
    hiddenUntil = Math.max(hiddenUntil, end)
    for (let next = pos + node.nodeSize; next < end;) {
      const sibling = doc.nodeAt(next)
      if (sibling === null) break
      decorations.push(Decoration.node(next, next + sibling.nodeSize, { class: "fold-hidden" }))
      next += sibling.nodeSize
    }
  }
  return DecorationSet.create(doc, decorations)
}

/** Whether a range of `doc` holds or sits in a heading or a callout. */
const touchesFoldable = (doc: PmNode, [from, to]: Span): boolean => {
  let found = false
  doc.nodesBetween(from, Math.min(to, doc.content.size), (node) => {
    if (found) return false
    found = node.type.name === "heading" || node.type.name === "callout"
    return !found && !node.isTextblock
  })
  return found
}

/**
 * Whether `tr` may change the toggles: a top-level block came or went, or a heading or callout
 * changed (its text is its label and key). Typing in a paragraph only moves them.
 */
const changesFoldables = (tr: Transaction): boolean => {
  if (tr.before.childCount !== tr.doc.childCount) return true
  const { before, after } = changedRanges(tr)
  return (
    before.some((span) => touchesFoldable(tr.before, span)) ||
    after.some((span) => touchesFoldable(tr.doc, span))
  )
}

/**
 * Records one block's fold state in `tr` (saved when applied) and moves the caret out of anything
 * it hides. `false` when the block is gone.
 */
const foldInto = (tr: Transaction, blockKey: string, folded: boolean): boolean => {
  const block = foldables(tr.doc).find((candidate) => candidate.key === blockKey)
  if (block === undefined) return false
  tr.setMeta(key, { [blockKey]: folded } satisfies Folds)
  if (!folded) return true
  const { from } = tr.selection
  const isCallout = block.node.type.name === "callout"
  const headingEnd = block.pos + block.node.nodeSize - 1
  const hides = isCallout
    ? from > block.pos && from < block.pos + block.node.nodeSize
    : from > headingEnd && from < sectionEnd(tr.doc, block)
  if (hides) {
    tr.setSelection(
      Selection.near(tr.doc.resolve(isCallout ? block.pos : headingEnd), isCallout ? -1 : 1),
    )
  }
  return true
}

const setFold = (view: EditorView, blockKey: string, folded: boolean) => {
  const { tr } = view.state
  if (foldInto(tr, blockKey, folded)) view.dispatch(tr)
}

/** The end of a heading's section: the next heading of its level or higher, or the document's end. */
const sectionEnd = (doc: PmNode, heading: Foldable): number => {
  const level = Number(heading.node.attrs["level"])
  let next = heading.pos + heading.node.nodeSize
  while (next < doc.content.size) {
    const sibling = doc.nodeAt(next)
    if (sibling === null) break
    if (sibling.type.name === "heading" && Number(sibling.attrs["level"]) <= level) break
    next += sibling.nodeSize
  }
  return next
}

/** The block the fold shortcut acts on: the innermost foldable callout, else the section's heading. */
const currentFoldable = (state: EditorState): Foldable | undefined => {
  const blocks = foldables(state.doc)
  const { from } = state.selection
  const callouts = blocks.filter(
    (block) =>
      block.node.type.name === "callout" &&
      from > block.pos &&
      from < block.pos + block.node.nodeSize,
  )
  if (callouts.length > 0) return callouts.at(-1)
  return blocks
    .filter((block) => block.node.type.name === "heading" && block.pos < from)
    .findLast((heading) => from <= sectionEnd(state.doc, heading))
}

export interface FoldingOptions {
  /** localStorage key for this person and document; `null` keeps folds for the session only. */
  readonly storageKey: string | null
}

/** Folds (`true`) or unfolds the block around the caret: the fold shortcuts. */
const setCurrent =
  (folded: boolean) =>
  ({ editor }: { editor: Editor }) => {
    const block = currentFoldable(editor.state)
    if (block === undefined) return false
    return editor.commands.command(({ tr }) => foldInto(tr, block.key, folded))
  }

/**
 * Folding for headings and foldable callouts. Each has a toggle; Ctrl+Shift+[ folds and
 * Ctrl+Shift+] unfolds the section around the caret (its callout, else its heading), or ⌘+Alt+[
 * and ⌘+Alt+] on Apple platforms, where ⌘+Shift+[ and ] switch browser tabs (the keys VS Code
 * uses). Fold state belongs to the reader: it lives in plugin state and localStorage, never in the
 * document, so it works the same in reading mode and is never shared with co-editors. A callout's
 * stored `folded` is only its default.
 */
export const Folding = Extension.create<FoldingOptions>({
  name: "folding",
  addOptions() {
    return { storageKey: null }
  },
  addProseMirrorPlugins() {
    const { storageKey } = this.options
    return [
      new Plugin<FoldState>({
        key,
        state: {
          init: (_config, state) => {
            const folds = readFolds(storageKey)
            return { folds, decorations: decorate(state.doc, folds) }
          },
          apply: (tr, previous) => {
            const change = tr.getMeta(key) as Folds | undefined
            if (change !== undefined) {
              const folds = { ...previous.folds, ...change }
              writeFolds(storageKey, folds)
              return { folds, decorations: decorate(tr.doc, folds) }
            }
            if (!tr.docChanged) return previous
            // Redrawn only when a heading or callout changed; otherwise the toggles just move.
            return {
              folds: previous.folds,
              decorations: changesFoldables(tr)
                ? decorate(tr.doc, previous.folds)
                : previous.decorations.map(tr.mapping, tr.doc),
            }
          },
        },
        props: {
          decorations: (state) => key.getState(state)?.decorations,
        },
        // Switching between editing and reading keeps the drawn toggles: retab them. A heading
        // or callout whose text changed keeps its toggle too: rename it.
        view: (initial) => {
          let editable = initial.editable
          return {
            update: (view, previous) => {
              if (view.state.doc !== previous.doc) {
                const labels = new Map(
                  foldables(view.state.doc).map((block) => [block.key, labelOf(block.node)]),
                )
                for (const button of view.dom.querySelectorAll<HTMLElement>(".fold-toggle")) {
                  const label = labels.get(button.dataset["foldKey"] ?? "")
                  if (label === undefined) continue
                  const name = toggleLabel(button.dataset["folded"] !== undefined, label)
                  if (button.getAttribute("aria-label") !== name)
                    button.setAttribute("aria-label", name)
                }
              }
              if (view.editable === editable) return
              editable = view.editable
              const tabIndex = toggleTabIndex(view)
              for (const button of view.dom.querySelectorAll<HTMLElement>(".fold-toggle")) {
                button.tabIndex = tabIndex
                if (button.classList.contains("fold-gutter")) placeGutter(button, editable)
              }
            },
          }
        },
      }),
    ]
  },
  addKeyboardShortcuts() {
    const prefix = isMacPlatform() ? "Mod-Alt" : "Ctrl-Shift"
    return { [`${prefix}-[`]: setCurrent(true), [`${prefix}-]`]: setCurrent(false) }
  },
})
