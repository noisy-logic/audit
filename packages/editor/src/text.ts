import { type JsonNode, childrenOf, stringAttr } from "./json.ts"

const INLINE: Record<string, true> = {
  text: true,
  mention: true,
  hardBreak: true,
  taskEmbed: true,
  fileAttachment: true,
  wikilink: true,
  tag: true,
  mathInline: true,
  footnoteRef: true,
}

/** The target a mention or a resolved link names: its id and type. */
export interface TextRef {
  readonly id: string
  readonly type: string
}

/** Whether a reference's label is shown in text; `undefined` shows every label. */
export type KeepRef = ((ref: TextRef) => boolean) | undefined

/**
 * Targets every reader sees: people and teams (the directory) and the `@channel`/`@here`
 * broadcasts, whose id is their name. Any other target may be hidden from some reader.
 */
export const isPublicRef = (ref: TextRef): boolean =>
  ref.type === "user" || ref.type === "team" || ref.id === ref.type

const inlineText = (node: JsonNode, keep: KeepRef): string => {
  switch (node.type) {
    case "mention": {
      if (
        keep !== undefined &&
        !keep({ id: stringAttr(node, "id"), type: stringAttr(node, "type", "user") })
      ) {
        return ""
      }
      const label = stringAttr(node, "label", stringAttr(node, "id"))
      return label.length > 0 ? `@${label}` : ""
    }
    case "taskEmbed":
      return "task"
    case "fileAttachment":
      return stringAttr(node, "name")
    case "wikilink": {
      const targetId = stringAttr(node, "targetId")
      // An unresolved link names no entity: its title is the writer's own text.
      if (
        keep !== undefined &&
        targetId.length > 0 &&
        !keep({ id: targetId, type: stringAttr(node, "targetType", "doc") })
      ) {
        return ""
      }
      return stringAttr(node, "alias", stringAttr(node, "title"))
    }
    case "tag":
      return `#${stringAttr(node, "path")}`
    case "mathInline":
      return stringAttr(node, "latex")
    case "footnoteRef":
      return ""
  }
  if (typeof node.text === "string") return node.text
  return childrenOf(node)
    .map((child) => inlineText(child, keep))
    .join("")
}

const collect = (node: JsonNode, parts: string[], keep: KeepRef): void => {
  if (node.type === "image") {
    const alt = stringAttr(node, "alt")
    if (alt.length > 0) parts.push(alt)
    return
  }
  const children = childrenOf(node)
  if (children.every((child) => INLINE[child.type ?? ""] === true)) {
    const text = inlineText(node, keep)
    if (text.length > 0) parts.push(text)
    return
  }
  for (const child of children) collect(child, parts, keep)
}

/**
 * Plain text of a document as its writer sees it. Blocks are separated by spaces and whitespace
 * is collapsed. `keep` limits which mention labels and link titles are written.
 */
export const jsonToText = (json: JsonNode | null | undefined, keep?: KeepRef): string => {
  if (json === null || json === undefined) return ""
  const parts: string[] = []
  collect(json, parts, keep)
  return parts.join(" ").replaceAll(/\s+/g, " ").trim()
}

/**
 * Plain text every reader of the document may get: search text, snippets and previews, which are
 * written once for all readers. Only the labels of public targets (`isPublicRef`) and of `own` (the
 * target a backlink snippet is about, which its readers can see) are written; the title of any
 * other mentioned or linked entity is left out, since some reader may not be allowed to see it.
 */
export const jsonToSharedText = (json: JsonNode | null | undefined, own?: string): string =>
  jsonToText(json, (ref) => isPublicRef(ref) || ref.id === own)
