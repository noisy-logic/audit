/**
 * A doc read without the editor: its shared Yjs text as the stored JSON, for the read-only renderer
 * (`RichTextView`). Reading mode and people who may only read see every node the editor draws
 * this way, without downloading TipTap; only a block an installed component draws needs the editor.
 */
import type { EnabledComponent } from "@audit/domain/components/schema"
import type { JsonNode } from "@audit/editor/json"
import {
  createAbsolutePositionFromRelativePosition,
  decodeRelativePosition,
  XmlElement,
  XmlText,
  type XmlFragment,
} from "yjs"

/** The fragment the editor's `Collaboration` extension binds to (`@audit/editor/ydoc`'s `FIELD`). */
export const TEXT_FIELD = "default"

/**
 * An open comment's range: two Yjs relative positions, base64, as `editor/comments-anchor` writes
 * them. The renderer draws it as the editor's highlight does: a `comment` mark on the text.
 */
export interface TextAnchor {
  readonly id: string
  readonly from: string
  readonly to: string
}

type Mark = NonNullable<JsonNode["marks"]>[number]

/** A run's marks: y-prosemirror keys each by its name, `name--hash` for marks that repeat. */
const marksOf = (attributes: Readonly<Record<string, unknown>> | undefined): Mark[] => {
  if (attributes === undefined) return []
  return Object.entries(attributes).map(([key, value]) => {
    const type = key.split("--")[0] ?? key
    return typeof value === "object" && value !== null && Object.keys(value).length > 0
      ? { type, attrs: value as Record<string, unknown> }
      : { type }
  })
}

/**
 * Places in the text, counted in one walk: an element's start and end one each, a character (or an
 * embed) one. Only ranges are compared, so the count need not match ProseMirror's.
 */
interface Layout {
  readonly starts: Map<unknown, number>
  readonly ends: Map<unknown, number>
}

const layoutOf = (fragment: XmlFragment): Layout => {
  const starts = new Map<unknown, number>()
  const ends = new Map<unknown, number>()
  let at = 0
  const visit = (node: unknown) => {
    starts.set(node, at)
    if (node instanceof XmlText) at += node.length
    else if (node instanceof XmlElement) {
      at += 1
      node.toArray().forEach(visit)
      ends.set(node, at)
      at += 1
    }
  }
  fragment.toArray().forEach(visit)
  ends.set(fragment, at)
  return { starts, ends }
}

const fromBase64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0))

/** Where a relative position is now, or `null` once its text is gone or it cannot be read. */
const placeOf = (fragment: XmlFragment, layout: Layout, encoded: string): number | null => {
  if (fragment.doc === null) return null
  let absolute
  try {
    absolute = createAbsolutePositionFromRelativePosition(
      decodeRelativePosition(fromBase64(encoded)),
      fragment.doc,
    )
  } catch {
    return null
  }
  if (absolute === null) return null
  const { type, index } = absolute
  if (type instanceof XmlText) {
    const start = layout.starts.get(type)
    return start === undefined ? null : start + index
  }
  if (type !== fragment && !(type instanceof XmlElement)) return null
  const child = (type as XmlFragment | XmlElement).toArray()[index]
  return (child === undefined ? layout.ends.get(type) : layout.starts.get(child)) ?? null
}

interface Range {
  readonly id: string
  readonly from: number
  readonly to: number
}

const nodeJson = (node: unknown, layout: Layout, ranges: ReadonlyArray<Range>): JsonNode[] => {
  if (node instanceof XmlElement) {
    const attrs = node.getAttributes()
    const content = node.toArray().flatMap((child) => nodeJson(child, layout, ranges))
    return [
      {
        type: node.nodeName,
        ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
        ...(content.length > 0 ? { content } : {}),
      },
    ]
  }
  if (node instanceof XmlText) {
    const delta = node.toDelta() as ReadonlyArray<{
      insert: unknown
      attributes?: Record<string, unknown>
    }>
    let at = layout.starts.get(node) ?? 0
    return delta.flatMap((run) => {
      const start = at
      const text = run.insert
      if (typeof text !== "string") {
        at += 1
        return []
      }
      at += text.length
      if (text === "") return []
      const marks = marksOf(run.attributes)
      // Cut the run where a comment starts or ends inside it; each piece carries the comments over it.
      const cuts = new Set([0, text.length])
      for (const range of ranges)
        for (const edge of [range.from, range.to])
          if (edge > start && edge < at) cuts.add(edge - start)
      const edges = [...cuts].toSorted((a, b) => a - b)
      return edges.slice(1).map((end, piece): JsonNode => {
        const begin = edges[piece] ?? 0
        const over = ranges
          .filter((range) => range.from <= start + begin && range.to >= start + end)
          .map((range): Mark => ({ type: "comment", attrs: { id: range.id } }))
        const all = [...marks, ...over]
        return {
          type: "text",
          text: text.slice(begin, end),
          ...(all.length > 0 ? { marks: all } : {}),
        }
      })
    })
  }
  return []
}

/** The doc's text as the editor would store it, with `anchors` as `comment` marks. */
export const fragmentJson = (
  fragment: XmlFragment,
  anchors: ReadonlyArray<TextAnchor> = [],
): JsonNode => {
  const layout = layoutOf(fragment)
  const ranges = anchors.flatMap((anchor): Range[] => {
    const from = placeOf(fragment, layout, anchor.from)
    const to = placeOf(fragment, layout, anchor.to)
    return from === null || to === null || from >= to ? [] : [{ id: anchor.id, from, to }]
  })
  return {
    type: "doc",
    content: fragment.toArray().flatMap((node) => nodeJson(node, layout, ranges)),
  }
}

/**
 * Whether reading `doc` needs the editor: a code block an enabled component draws (a fence
 * language `component.type` it declares, as `editor/component-blocks` reads it). Everything else
 * the read-only renderer draws as the editor does.
 */
export const needsEditorToRead = (
  doc: JsonNode,
  components: ReadonlyArray<EnabledComponent>,
): boolean => {
  if (components.length === 0) return false
  const visit = (node: JsonNode): boolean => {
    if (node.type === "codeBlock") {
      const language = node.attrs?.["language"]
      const match =
        typeof language === "string"
          ? /^([a-z][a-z0-9-]{0,39})\.([A-Za-z0-9_-]{1,64})$/.exec(language)
          : null
      if (match === null) return false
      return components.some(
        (component) =>
          component.id === match[1] &&
          component.contributes.docBlocks?.some((block) => block.type === match[2]) === true,
      )
    }
    return node.content?.some(visit) === true
  }
  return visit(doc)
}
