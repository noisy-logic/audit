/**
 * A doc's text cut at its top-level headings: what a passage found in it names as
 * `[[Doc#Heading]]`. The text is the shared text search indexes, so a hidden title stays hidden.
 */
import { childrenOf, isJsonNode, stringAttr } from "@audit/editor/json"
import { jsonToSharedText } from "@audit/editor/text"

export interface DocSection {
  /** The heading's text; `""` for the part before the first heading. */
  readonly heading: string
  /** The heading's block id, which `[[Doc#Heading]]` links and `doc_anchors` use; null without one. */
  readonly anchor: string | null
  /** The blocks under it, one line each. */
  readonly text: string
}

/** The sections of a doc's stored JSON content; none when it holds no document. */
export const docSections = (content: unknown): ReadonlyArray<DocSection> => {
  if (!isJsonNode(content)) return []
  const sections: Array<{ heading: string; anchor: string | null; body: Array<string> }> = [
    { heading: "", anchor: null, body: [] },
  ]
  for (const node of childrenOf(content)) {
    const text = jsonToSharedText(node)
    if (node.type === "heading") {
      const id = stringAttr(node, "id")
      sections.push({ heading: text, anchor: id === "" ? null : id, body: [] })
    } else sections.at(-1)?.body.push(text)
  }
  return sections.map((section) => ({
    heading: section.heading,
    anchor: section.anchor,
    text: section.body.join("\n"),
  }))
}
