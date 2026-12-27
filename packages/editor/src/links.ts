/**
 * Wikilinks, embeds and anchors in a stored document: what `references` and `doc_anchors` are
 * derived from, and the rewrites that resolve or unresolve link targets.
 */
import { BLOCK_ID_TYPES, newBlockId } from "./extensions.ts"
import { RICH_DOC_LIMITS } from "./sanitize.ts"
import { type JsonNode, childrenOf, isJsonNode, stringAttr } from "./json.ts"
import { SNIPPET_MAX } from "./mentions.ts"
import { isPublicRef, jsonToSharedText, type TextRef } from "./text.ts"

/** The node types that link to another entity by id (or, unresolved, by title). */
export const LINK_NODE_TYPES = ["wikilink", "embed"] as const
export type LinkNodeType = (typeof LINK_NODE_TYPES)[number]

/** The target attributes of a `wikilink` or `embed` node. */
export interface LinkTarget {
  readonly targetType: string
  /** `null` while the link is unresolved: only `title` is known. */
  readonly targetId: string | null
  /** A heading id, or `^` and a block id; for unresolved links, possibly the heading text. */
  readonly anchor: string | null
  readonly title: string
}

/** A link in a document, with the text of the block it sits in. */
export interface DocLink extends LinkTarget {
  readonly kind: LinkNodeType
  /**
   * The text of the block the link sits in, at most `SNIPPET_MAX` characters, with only the titles
   * every reader may see and the link's own (`jsonToSharedText`).
   */
  readonly snippet: string
}

const isLinkType = (type: string | undefined): type is LinkNodeType =>
  type === "wikilink" || type === "embed"

const nullableString = (node: JsonNode, name: string): string | null => {
  const value = node.attrs?.[name]
  return typeof value === "string" && value.length > 0 ? value : null
}

/** The target of a `wikilink` or `embed` node. */
export const linkTargetOf = (node: JsonNode): LinkTarget => ({
  targetType: stringAttr(node, "targetType", "doc"),
  targetId: nullableString(node, "targetId"),
  anchor: nullableString(node, "anchor"),
  title: stringAttr(node, "title"),
})

const snippetOf = (block: JsonNode, own?: string): string =>
  jsonToSharedText(block, own).slice(0, SNIPPET_MAX)

/**
 * Every distinct wikilink and embed in a document, in document order. A link is identified by its
 * kind, its target (the id, or the type and title while unresolved: `[[Guides]]` and `[[Guides/]]`
 * are two) and its anchor. Links to the doc itself
 * (`[[#^id]]`, no id and no title) are left out: they name no other entity.
 */
export const extractLinks = (json: unknown): DocLink[] => {
  if (!isJsonNode(json)) return []
  const found = new Map<string, DocLink>()
  const walk = (node: JsonNode, block: JsonNode): void => {
    if (isLinkType(node.type)) {
      const target = linkTargetOf(node)
      if (target.targetId === null && target.title.length === 0) return
      const key = `${node.type}\u0000${target.targetId ?? `\u0000${target.targetType}\u0000${target.title}`}\u0000${target.anchor ?? ""}`
      if (!found.has(key)) {
        found.set(key, {
          kind: node.type,
          ...target,
          snippet: snippetOf(node.type === "embed" ? node : block, target.targetId ?? undefined),
        })
      }
      return
    }
    const children = childrenOf(node)
    // The nearest ancestor holding inline content supplies the snippet.
    const inline = children.some((child) => child.type === "text" || isLinkType(child.type))
    for (const child of children) walk(child, inline ? node : block)
  }
  walk(json, json)
  return [...found.values()]
}

export type AnchorKind = "heading" | "block"

/** A heading or block a link can point at. */
export interface DocAnchor {
  /** The block's `id`. */
  readonly anchorId: string
  readonly kind: AnchorKind
  /**
   * The heading text, or the first `SNIPPET_MAX` characters of the block, with only the titles
   * every reader may see (`jsonToSharedText`): anchors are listed to every reader of the doc.
   */
  readonly text: string
  /** Order in the document, from 0. */
  readonly position: number
}

const ID_TYPES = new Set<string>(BLOCK_ID_TYPES)

/**
 * A block's text for anchor lists; display math shows its TeX, and an embed its title when every
 * reader may see it (unresolved, or a public target).
 */
const blockText = (node: JsonNode): string => {
  if (node.type === "embed") {
    const target = linkTargetOf(node)
    const shown =
      target.targetId === null || isPublicRef({ id: target.targetId, type: target.targetType })
    return shown ? target.title.slice(0, SNIPPET_MAX) : ""
  }
  if (node.type === "mathBlock") return stringAttr(node, "latex").slice(0, SNIPPET_MAX)
  return snippetOf(node)
}

/**
 * Paragraphs that are not linked on their own: an item's first paragraph (the item's id is the
 * one links use) and table cells.
 */
const ownedParagraph = (node: JsonNode, parent: JsonNode, index: number) =>
  node.type === "paragraph" &&
  (((parent.type === "listItem" || parent.type === "taskItem") && index === 0) ||
    parent.type === "tableCell" ||
    parent.type === "tableHeader")

/** The headings and blocks with an id, in document order. The first block with an id wins. */
export const extractAnchors = (json: unknown): DocAnchor[] => {
  if (!isJsonNode(json)) return []
  const found = new Map<string, DocAnchor>()
  const walk = (node: JsonNode, parent: JsonNode, index: number): void => {
    const id = nullableString(node, "id")
    if (
      id !== null &&
      ID_TYPES.has(node.type ?? "") &&
      !found.has(id) &&
      !ownedParagraph(node, parent, index)
    ) {
      const heading = node.type === "heading"
      found.set(id, {
        anchorId: id,
        kind: heading ? "heading" : "block",
        text: heading ? jsonToSharedText(node) : blockText(node),
        position: found.size,
      })
    }
    childrenOf(node).forEach((child, childIndex) => walk(child, node, childIndex))
  }
  walk(json, json, 0)
  return [...found.values()]
}

/**
 * The document with each wikilink and embed target passed through `change`. Returns the same
 * object when nothing changed, so callers can tell whether a rewrite happened.
 */
export const mapLinks = (
  json: JsonNode,
  change: (target: LinkTarget, kind: LinkNodeType) => LinkTarget,
): JsonNode => {
  const map = (node: JsonNode): JsonNode => {
    if (isLinkType(node.type)) {
      const before = linkTargetOf(node)
      const after = change(before, node.type)
      if (
        after.targetType === before.targetType &&
        after.targetId === before.targetId &&
        after.anchor === before.anchor &&
        after.title === before.title
      ) {
        return node
      }
      return { ...node, attrs: { ...node.attrs, ...after } }
    }
    const children = childrenOf(node)
    if (children.length === 0) return node
    const mapped = children.map(map)
    return mapped.every((child, index) => child === children[index])
      ? node
      : { ...node, content: mapped }
  }
  return map(json)
}

/**
 * The document with every unresolved task link turned into the text it shows: its alias, else what
 * was written (`engineering#34`). A ref names a task only while one answers to it; what nothing
 * answers to, or what the writer may not see, is plain text. Returns `json` itself when there is
 * none.
 */
export const unlinkUnresolvedTasks = (json: JsonNode): JsonNode => {
  const map = (node: JsonNode): JsonNode => {
    if (node.type === "wikilink") {
      const target = linkTargetOf(node)
      if (target.targetType !== "task" || target.targetId !== null) return node
      const alias = nullableString(node, "alias")
      return { type: "text", text: alias ?? target.title }
    }
    const children = childrenOf(node)
    if (children.length === 0) return node
    const mapped = children.map(map)
    if (mapped.every((child, index) => child === children[index])) return node
    // Text next to text of the same marks is one node, as the editor keeps it.
    const content: JsonNode[] = []
    for (const child of mapped) {
      const previous = content.at(-1)
      if (child.type === "text" && (child.text ?? "") === "") continue
      if (
        child.type === "text" &&
        previous?.type === "text" &&
        JSON.stringify(previous.marks ?? []) === JSON.stringify(child.marks ?? [])
      ) {
        content[content.length - 1] = {
          ...previous,
          text: `${previous.text ?? ""}${child.text ?? ""}`,
        }
      } else content.push(child)
    }
    return { ...node, content }
  }
  return map(json)
}

/** The node types whose shown text names another entity: mentions, wikilinks and embeds. */
const isRefType = (type: string | undefined) => type === "mention" || isLinkType(type)

/** The entity a mention or a resolved wikilink or embed names; `null` for unresolved links. */
const refOf = (node: JsonNode): TextRef | null => {
  if (node.type === "mention") {
    return { id: stringAttr(node, "id"), type: stringAttr(node, "type", "user") }
  }
  const target = linkTargetOf(node)
  return target.targetId === null ? null : { id: target.targetId, type: target.targetType }
}

/**
 * The ids of the entities the document's mentions, wikilinks and embeds name whose titles some
 * reader may not be allowed to see (every target but `isPublicRef` ones), each once.
 */
export const privateRefIds = (json: unknown): string[] => {
  const found = new Set<string>()
  // Deeper documents are refused when cleaned; untrusted input stops here.
  const walk = (node: JsonNode, depth: number): void => {
    if (depth > RICH_DOC_LIMITS.depth) return
    if (isRefType(node.type)) {
      const ref = refOf(node)
      if (ref !== null && ref.id.length > 0 && !isPublicRef(ref)) found.add(ref.id)
      return
    }
    for (const child of childrenOf(node)) walk(child, depth + 1)
  }
  if (isJsonNode(json)) walk(json, 1)
  return [...found]
}

/** The text a mention (`label`) or a wikilink or embed (`title` and `alias`) shows. */
export interface RefLabel {
  readonly label: string
  readonly alias: string | null
}

const labelOf = (node: JsonNode): RefLabel =>
  node.type === "mention"
    ? { label: stringAttr(node, "label"), alias: null }
    : { label: stringAttr(node, "title"), alias: nullableString(node, "alias") }

/**
 * The shown text of every mention, wikilink and embed naming an entity, by target id, in document
 * order.
 */
export const refLabels = (json: JsonNode): ReadonlyMap<string, ReadonlyArray<RefLabel>> => {
  const found = new Map<string, RefLabel[]>()
  const walk = (node: JsonNode, depth: number): void => {
    if (depth > RICH_DOC_LIMITS.depth) return
    if (isRefType(node.type)) {
      const ref = refOf(node)
      if (ref !== null) found.set(ref.id, [...(found.get(ref.id) ?? []), labelOf(node)])
      return
    }
    for (const child of childrenOf(node)) walk(child, depth + 1)
  }
  walk(json, 1)
  return found
}

/**
 * The document with the shown text of each mention, wikilink and embed whose target `change`
 * answers for replaced by that answer (a mention takes only the label). `occurrence` counts the
 * nodes naming that target before this one, in document order. Returns the same object when
 * nothing changed.
 */
export const relabelRefs = (
  json: JsonNode,
  change: (ref: TextRef, occurrence: number) => RefLabel | undefined,
): JsonNode => {
  const seen = new Map<string, number>()
  const map = (node: JsonNode, depth: number): JsonNode => {
    if (depth > RICH_DOC_LIMITS.depth) return node
    if (isRefType(node.type)) {
      const ref = refOf(node)
      if (ref === null) return node
      const occurrence = seen.get(ref.id) ?? 0
      seen.set(ref.id, occurrence + 1)
      const next = change(ref, occurrence)
      if (next === undefined) return node
      const { label, alias } = next
      if (node.type === "mention") {
        return node.attrs?.label === label ? node : { ...node, attrs: { ...node.attrs, label } }
      }
      return node.attrs?.title === label && (node.attrs?.alias ?? null) === alias
        ? node
        : { ...node, attrs: { ...node.attrs, title: label, alias } }
    }
    const children = childrenOf(node)
    if (children.length === 0) return node
    const mapped = children.map((child) => map(child, depth + 1))
    return mapped.every((child, index) => child === children[index])
      ? node
      : { ...node, content: mapped }
  }
  return map(json, 1)
}

/**
 * The document with a fresh id on every block of `types` that has none (every block the editor
 * gives an id to, by default; empty paragraphs are no link target), so its headings and blocks are
 * link targets at once; ids already held are kept and never repeated. For content stored without
 * passing through the editor.
 */
export const withBlockIds = (
  json: JsonNode,
  types: ReadonlyArray<string> = BLOCK_ID_TYPES,
): JsonNode => {
  const wanted = new Set(types)
  const taken = new Set<string>()
  const collect = (node: JsonNode): void => {
    const id = node.attrs?.id
    if (typeof id === "string" && id.length > 0) taken.add(id)
    for (const child of childrenOf(node)) collect(child)
  }
  collect(json)
  const map = (node: JsonNode): JsonNode => {
    const children = childrenOf(node)
    const mapped = children.map(map)
    const same = mapped.every((child, at) => child === children[at])
    const id = node.attrs?.id
    const empty = node.type === "paragraph" && children.length === 0
    if (wanted.has(node.type ?? "") && !empty && (typeof id !== "string" || id.length === 0)) {
      let fresh = newBlockId()
      while (taken.has(fresh)) fresh = newBlockId()
      taken.add(fresh)
      return {
        ...node,
        attrs: { ...node.attrs, id: fresh },
        ...(same ? {} : { content: mapped }),
      }
    }
    return same ? node : { ...node, content: mapped }
  }
  return map(json)
}

/** Whether any block of the document carries an id (as a lossless export's blocks do). */
export const hasBlockIds = (json: JsonNode): boolean => {
  const id = json.attrs?.id
  if (ID_TYPES.has(json.type ?? "") && typeof id === "string" && id.length > 0) return true
  return childrenOf(json).some(hasBlockIds)
}
