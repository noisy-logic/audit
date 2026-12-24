/**
 * Links stored in doc content: the `references` and `doc_anchors` derived from it, the check that
 * every target id carried into a doc is one its writer may see, and title resolution on import.
 */
import { CurrentActor } from "@audit/domain/actor"
import type { DocAnchor } from "@audit/domain/docs/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { extractAnchors, extractLinks, mapLinks } from "@audit/editor/links"
import { extractMentions, unlinkMentions } from "@audit/editor/mentions"
import { Effect } from "effect"
import {
  type NamedTarget,
  type NamedTargetType,
  ReferenceStore,
  syncContentReferences,
} from "../references.ts"
import { syncDocTags } from "../tags/tags.ts"
import { DocsReads, DocsStore, type DocRow } from "./ports.ts"

/** Makes the doc's `doc_anchors` exactly the anchors in its content. */
const syncAnchors = (docId: DocId, anchors: ReadonlyArray<DocAnchor>) =>
  Effect.gen(function* () {
    const reads = yield* DocsReads
    const store = yield* DocsStore
    const current = new Map((yield* reads.listAnchors(docId)).map((row) => [row.anchorId, row]))
    const wanted = new Set(anchors.map((anchor) => anchor.anchorId))
    yield* store.deleteAnchors(
      docId,
      [...current.keys()].filter((anchorId) => !wanted.has(anchorId)),
    )
    yield* store.upsertAnchors(
      docId,
      anchors.filter((anchor) => {
        const row = current.get(anchor.anchorId)
        return (
          row === undefined ||
          row.kind !== anchor.kind ||
          row.text !== anchor.text ||
          row.position !== anchor.position
        )
      }),
    )
  })

/**
 * Makes the doc's mention, wikilink and embed references and its anchors exactly what `json`
 * holds; a doc in the trash too.
 */
export const syncDocReferences = (docId: DocId, json: JsonNode) =>
  Effect.gen(function* () {
    yield* syncContentReferences(docId, json, { unresolved: true })
    yield* syncAnchors(docId, extractAnchors(json))
  })

/**
 * Makes a live doc's references, anchors and tags exactly what `json` holds. Runs in the
 * transaction that stores the content.
 */
export const syncDocLinks = (docId: DocId, json: JsonNode) =>
  Effect.gen(function* () {
    yield* syncDocReferences(docId, json)
    yield* syncDocTags(docId, json)
  })

/**
 * Same-note links (`[[#Heading]]`, `[[#^id]]`: no target and no title) become links to `docId`,
 * the doc they sit in; an anchor naming one of its headings by text becomes that heading's id.
 * Returns `json` itself when there are none.
 */
export const resolveSameNoteLinks = (docId: DocId, json: JsonNode): JsonNode => {
  const anchors = extractAnchors(json)
  return mapLinks(json, (target) =>
    target.targetType === "doc" &&
    target.targetId === null &&
    target.title.length === 0 &&
    target.anchor !== null
      ? { ...target, targetId: docId, anchor: headingAnchor(target.anchor, anchors) }
      : target,
  )
}

/**
 * Content with every target id the actor may not see treated as missing: a wikilink or embed to
 * it becomes an unresolved link to the title it shows, and a mention of it becomes its text.
 * Target ids arriving in a doc (pasted, imported, edited by the assistant) are untrusted: only
 * the ids the doc already references (`docId`, checked when they were added) and the ids the
 * actor can see are kept, so a hidden id answers exactly like a missing one. Returns `json`
 * itself when nothing changed.
 */
export const vetLinkTargets = (docId: DocId | null, json: JsonNode) =>
  Effect.gen(function* () {
    const store = yield* ReferenceStore
    const actor = yield* CurrentActor
    const known = new Set<string>(docId === null ? [] : [docId])
    if (docId !== null) {
      for (const kind of ["mention", "wikilink", "embed"] as const) {
        for (const row of yield* store.listTargets(docId, kind)) {
          if (row.targetId !== null) known.add(row.targetId)
        }
      }
    }
    const carried = new Set<string>()
    for (const link of extractLinks(json)) {
      if (link.targetId !== null && !known.has(link.targetId)) carried.add(link.targetId)
    }
    for (const mention of extractMentions(json)) {
      if (!known.has(mention.id)) carried.add(mention.id)
    }
    if (carried.size === 0) return json
    const visible = new Set<string>(yield* store.filterVisible(actor, [...carried] as EntityId[]))
    const kept = (id: string) => known.has(id) || visible.has(id)
    const links = mapLinks(json, (target) =>
      target.targetId === null || kept(target.targetId) ? target : { ...target, targetId: null },
    )
    return unlinkMentions(links, (mention) => kept(mention.id))
  })

/** How close a candidate doc sits to the doc a link is in: same parent, same project, anywhere. */
export const closeness = (candidate: DocRow, placement: Placement) => {
  if (candidate.parentId === placement.parentId) return 0
  if (candidate.projectId === placement.projectId) return 1
  return 2
}

export interface Placement {
  readonly parentId: EntityId
  readonly projectId: string | null
}

/**
 * The doc among `candidates` titled `title` (or with it as an alias, ignoring case) closest to
 * `placement`; `undefined` when none is, or several are equally close.
 */
export const closestTitled = (
  candidates: ReadonlyArray<DocRow>,
  title: string,
  placement: Placement,
): DocRow | undefined => {
  const lower = title.toLowerCase()
  const named = candidates.filter(
    (doc) =>
      doc.title.toLowerCase() === lower ||
      doc.aliases.some((alias) => alias.toLowerCase() === lower),
  )
  const best = Math.min(...named.map((doc) => closeness(doc, placement)))
  const closest = named.filter((doc) => closeness(doc, placement) === best)
  return closest.length === 1 ? closest[0] : undefined
}

/** The visible doc a link titled `title` resolves to from `placement` (`closestTitled`). */
export const visibleDocTitled = (title: string, placement: Placement) =>
  Effect.gen(function* () {
    if (title.length === 0) return undefined
    const reads = yield* DocsReads
    const candidates = yield* reads.listVisibleDocsTitled(yield* CurrentActor, [
      title.toLowerCase(),
    ])
    return closestTitled(candidates, title, placement)
  })

/** Rich text whose unresolved links `resolveLinksIn` resolves, from where it is placed. */
export interface LinkSource {
  readonly json: JsonNode
  readonly placement: Placement
  /** The doc-link titles that may resolve (a vault: those no note in it answers); all if omitted. */
  readonly titles?: ReadonlySet<string>
  /**
   * The text this one replaces (a doc's stored content). Its unresolved links were left so by
   * whoever wrote them: as many of each (same type, title and anchor) stay unresolved, in document
   * order, and only links added since resolve for the actor.
   */
  readonly previous?: JsonNode
}

/** One unresolved link's identity: its type, title and anchor. */
const unresolvedKey = (link: {
  readonly targetType: string
  readonly title: string
  readonly anchor: string | null
}) => `${link.targetType}\u0000${link.title}\u0000${link.anchor ?? ""}`

/** How many unresolved links of each identity `json` holds. */
const unresolvedCounts = (json: JsonNode | undefined) => {
  const counts = new Map<string, number>()
  if (json === undefined) return counts
  for (const link of extractLinks(json)) {
    if (link.targetId !== null) continue
    const key = unresolvedKey(link)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

export interface ResolvedLinks {
  /** `json` itself when nothing resolved. */
  readonly json: JsonNode
  /** The text of each link several visible items answer to (`Title` or `Title#anchor`). */
  readonly ambiguous: ReadonlyArray<string>
  /** How many links resolved. */
  readonly resolved: number
}

const NAMED_TYPES: Readonly<Record<string, true>> = { task: true, user: true, channel: true }
const nameKey = (type: string, name: string) => `${type}\u0000${name.toLowerCase()}`
const linkText = (title: string, anchor: string | null) =>
  anchor === null ? title : `${title}#${anchor}`

/**
 * Resolves the unresolved links of each source among what the actor can see, as the portable
 * export writes them. `[[Title]]` is a doc by title or alias, the closest to the source winning (a
 * doc in the same folder, then the same project, then any), or else the one event of that name;
 * `[[ENG-1]]` is a task by key, `[[@Name]]` a person and `[[~name]]` a channel. A link takes the
 * target's title, and an anchor naming a doc heading by its text that heading's id. A name that
 * several items answer equally (two docs as close, two people called Ana, two events) stays
 * unresolved and is listed in `ambiguous`; a name nothing answers stays unresolved. One lookup for
 * all sources.
 */
export const resolveLinksIn = (sources: ReadonlyArray<LinkSource>) =>
  Effect.gen(function* () {
    const reads = yield* DocsReads
    const store = yield* ReferenceStore
    const actor = yield* CurrentActor
    const open = sources.map((source) =>
      extractLinks(source.json).filter(
        (link) =>
          link.targetId === null &&
          link.title.length > 0 &&
          (link.targetType !== "doc" || (source.titles?.has(link.title) ?? true)),
      ),
    )
    const docTitles = [
      ...new Set(
        open.flatMap((links) =>
          links.filter((link) => link.targetType === "doc").map((link) => link.title.toLowerCase()),
        ),
      ),
    ]
    const candidates =
      docTitles.length === 0 ? [] : yield* reads.listVisibleDocsTitled(actor, docTitles)
    const titledDocs = (title: string) => {
      const lower = title.toLowerCase()
      return candidates.filter(
        (doc) =>
          doc.title.toLowerCase() === lower ||
          doc.aliases.some((alias) => alias.toLowerCase() === lower),
      )
    }
    // Doc titles no visible doc has may name an event.
    const names = open.flatMap((links) =>
      links.flatMap((link) =>
        NAMED_TYPES[link.targetType] === true
          ? [{ type: link.targetType as NamedTargetType, name: link.title }]
          : link.targetType === "doc" && titledDocs(link.title).length === 0
            ? [{ type: "event" as const, name: link.title }]
            : [],
      ),
    )
    const named = new Map<string, NamedTarget | null>()
    for (const target of names.length === 0 ? [] : yield* store.listNamedTargets(actor, names)) {
      const key = nameKey(target.type, target.name)
      const seen = named.get(key)
      named.set(key, seen === undefined || seen?.id === target.id ? target : null)
    }
    const anchors = new Map<string, ReadonlyArray<DocAnchor>>()
    return yield* Effect.forEach(sources, (source, at) =>
      Effect.gen(function* () {
        const ambiguous = new Set<string>()
        let resolved = 0
        const chosen = new Map<string, DocRow>()
        for (const link of open[at]!) {
          if (link.targetType !== "doc" || chosen.has(link.title)) continue
          const docs = titledDocs(link.title)
          if (docs.length === 0) continue
          const doc = closestTitled(docs, link.title, source.placement)
          if (doc === undefined) {
            ambiguous.add(linkText(link.title, link.anchor))
            continue
          }
          chosen.set(link.title, doc)
          if (!anchors.has(doc.id)) anchors.set(doc.id, yield* reads.listAnchors(doc.id))
        }
        const wanted = new Set(open[at]!.map((link) => nameKey(link.targetType, link.title)))
        const standing = unresolvedCounts(source.previous)
        const json = mapLinks(source.json, (target) => {
          if (target.targetId !== null || !wanted.has(nameKey(target.targetType, target.title))) {
            return target
          }
          const key = unresolvedKey(target)
          const left = standing.get(key) ?? 0
          if (left > 0) {
            standing.set(key, left - 1)
            return target
          }
          const doc = target.targetType === "doc" ? chosen.get(target.title) : undefined
          if (doc !== undefined) {
            resolved += 1
            return {
              ...target,
              targetId: doc.id,
              title: doc.title,
              anchor: headingAnchor(target.anchor, anchors.get(doc.id) ?? []),
            }
          }
          if (target.targetType === "doc" && titledDocs(target.title).length > 0) return target
          const type = target.targetType === "doc" ? "event" : target.targetType
          const hit = named.get(nameKey(type, target.title))
          if (hit === null) ambiguous.add(linkText(target.title, target.anchor))
          if (hit == null) return target
          resolved += 1
          return { ...target, targetType: type, targetId: hit.id, title: hit.title, anchor: null }
        })
        return { json, ambiguous: [...ambiguous], resolved } satisfies ResolvedLinks
      }),
    )
  })

/**
 * The unresolved links of one rich text resolved from `placement` (`resolveLinksIn`); with
 * `previous`, only those added since.
 */
export const resolveLinks = (json: JsonNode, placement: Placement, previous?: JsonNode) =>
  resolveLinksIn([
    previous === undefined ? { json, placement } : { json, placement, previous },
  ]).pipe(Effect.map(([resolved]) => resolved!))

/** An anchor naming a heading by its text becomes the heading's id; others stay as they are. */
export const headingAnchor = (anchor: string | null, anchors: ReadonlyArray<DocAnchor>) => {
  if (anchor === null || anchor.startsWith("^")) return anchor
  if (anchors.some((row) => row.anchorId === anchor)) return anchor
  const text = anchor.toLowerCase()
  const heading = anchors.find((row) => row.kind === "heading" && row.text.toLowerCase() === text)
  return heading?.anchorId ?? anchor
}
