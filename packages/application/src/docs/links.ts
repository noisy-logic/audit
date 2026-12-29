/**
 * Links stored in doc content: the `references` and `doc_anchors` derived from it, the check that
 * every target id carried into a doc is one its writer may see, and title resolution on import.
 */
import { CurrentActor } from "@audit/domain/actor"
import type { DocAnchor } from "@audit/domain/docs/schema"
import type { EntityType } from "@audit/domain/entity"
import type { DocId, EntityId, ProjectId } from "@audit/domain/ids"
import { parseItemRef, parseProjectRef, parseTaskRef } from "@audit/domain/projects/refs"
import type { JsonNode } from "@audit/editor/json"
import {
  extractAnchors,
  extractLinks,
  type LinkTarget,
  mapLinks,
  unlinkUnresolvedTasks,
} from "@audit/editor/links"
import { extractMentions, unlinkMentions } from "@audit/editor/mentions"
import { Effect } from "effect"
import {
  findNamedTargets,
  type NamedTarget,
  ReferenceStore,
  resolveEntities,
  syncContentReferences,
} from "../references.ts"
import { ItemResolvers } from "../items.ts"
import { ProjectReads, type ProjectRefHit, type ProjectRefQuery } from "../projects/ports.ts"
import { syncDocTags } from "../tags/tags.ts"
import { DocsReads, DocsStore, type TitledDocRow, type TitledPlaceRow } from "./ports.ts"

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

/** `[[Folder/Note]]`: the note's name and the folders written before it; `null` for a plain name. */
const linkPath = (text: string) => {
  const parts = text.split("/").map((part) => part.trim().toLowerCase())
  if (parts.length < 2 || parts.some((part) => part.length === 0)) return null
  return { name: parts.at(-1)!, folders: parts.slice(0, -1) }
}

/** What a link may name by its title: a doc, a folder or a file, where it sits. */
export interface Titled {
  readonly title: string
  readonly aliases?: ReadonlyArray<string>
  readonly folders: ReadonlyArray<string>
  readonly parentId: EntityId
  readonly projectId: string | null
}

/**
 * Whether `doc` answers to the link text `text`, ignoring case: by its title or an alias, or, for
 * a path (`[[Folder/Note]]`, as Obsidian writes a link a name alone would not decide), by its
 * title after the folders it is in, matched from the end.
 */
export const answersTo = (doc: Titled, text: string) => {
  const lower = text.toLowerCase()
  if (doc.title.toLowerCase() === lower) return true
  if (doc.aliases?.some((alias) => alias.toLowerCase() === lower) === true) return true
  const path = linkPath(text)
  if (path === null || doc.title.toLowerCase() !== path.name) return false
  const offset = doc.folders.length - path.folders.length
  return (
    offset >= 0 &&
    path.folders.every((folder, at) => doc.folders[offset + at]?.toLowerCase() === folder)
  )
}

/** The titles a lookup needs for link texts: each text and, for a path, the note's name. */
export const lookupTitles = (texts: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(
    texts.flatMap((text) => {
      const path = linkPath(text)
      return path === null ? [text.toLowerCase()] : [text.toLowerCase(), path.name]
    }),
  ),
]

/**
 * How close a candidate doc sits to where a link is, compared in order, smaller first, as
 * Obsidian resolves a name several notes share: in the same folder, then in the same project (or
 * the space), then the shortest path from its top.
 */
const closeness = (candidate: Titled, placement: Placement) => [
  candidate.parentId === placement.parentId ? 0 : 1,
  candidate.projectId === placement.projectId ? 0 : 1,
  candidate.folders.length,
]

/** Negative when `a` is closer to `placement` than `b`, positive when farther, 0 when as close. */
export const compareCloseness = (a: Titled, b: Titled, placement: Placement) => {
  const left = closeness(a, placement)
  const right = closeness(b, placement)
  for (const [at, value] of left.entries()) {
    if (value !== right[at]) return value - right[at]!
  }
  return 0
}

export interface Placement {
  /** Where the text is: a doc's folder (or project, or the space), a channel; `null` for nowhere. */
  readonly parentId: EntityId | null
  readonly projectId: string | null
}

/**
 * The doc among `candidates` answering to `title` (`answersTo`) closest to `placement`;
 * `undefined` when none does, or several are equally close.
 */
export const closestTitled = <T extends Titled>(
  candidates: ReadonlyArray<T>,
  title: string,
  placement: Placement,
): T | undefined => {
  const named = candidates.filter((doc) => answersTo(doc, title))
  const best = named.toSorted((a, b) => compareCloseness(a, b, placement))
  return best.length === 1 ||
    (best.length > 1 && compareCloseness(best[0]!, best[1]!, placement) < 0)
    ? best[0]
    : undefined
}

/** The visible doc a link titled `title` resolves to from `placement` (`closestTitled`). */
export const visibleDocTitled = (title: string, placement: Placement) =>
  Effect.gen(function* () {
    if (title.length === 0) return undefined
    const reads = yield* DocsReads
    const candidates = yield* reads.listVisibleDocsTitled(
      yield* CurrentActor,
      lookupTitles([title]),
    )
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

const NAMED_TYPES: Readonly<Record<string, true>> = { user: true, channel: true }
const nameKey = (type: string, name: string) => `${type}\u0000${name.toLowerCase()}`
const linkText = (title: string, anchor: string | null) =>
  anchor === null ? title : `${title}#${anchor}`

/** Whether `doc`'s title or one of its aliases is `text` itself, ignoring case. */
const titledExactly = (doc: TitledDocRow, text: string) => {
  const lower = text.toLowerCase()
  return (
    doc.title.toLowerCase() === lower || doc.aliases.some((alias) => alias.toLowerCase() === lower)
  )
}

/**
 * Link types whose title names a doc, a folder or a file (`[[Guides/]]`, `[[budget.xlsx]]`), and
 * the kinds each is looked for as, in order, as Obsidian reads it: a name with a file's extension
 * is first a file, a name written as a folder's only a project or a folder; a doc always before a
 * folder (Obsidian links no folder), and an item of a type named by its title (an event) last.
 */
const KINDS = {
  file: ["file", "doc", "folder", "item"],
  doc: ["doc", "project", "folder", "item"],
  folder: ["project", "folder"],
} as const

type PlacedLink = LinkTarget & { readonly targetType: keyof typeof KINDS }

const isPlaced = (link: LinkTarget): link is PlacedLink => Object.hasOwn(KINDS, link.targetType)

/**
 * What an unresolved link names among projects, if it names one:
 * - `task`: `engineering#34` or `#34` written in running text (`#34` only in a project);
 * - `bracket`: `[[engineering#34]]`, a task if `engineering` is a project the writer may see,
 *   else a heading, as Obsidian reads it;
 * - `path`: `[[engineering/Guides/Onboarding]]`, `rest` being what follows the project;
 * - `project`: `[[engineering]]` or `[[engineering/]]`, the project itself.
 */
type ProjectName =
  | { readonly kind: "task" | "bracket" | "project"; readonly query: ProjectRefQuery }
  | { readonly kind: "path"; readonly query: ProjectRefQuery; readonly rest: string }

const projectNameOf = (link: LinkTarget, placement: Placement): ProjectName | null => {
  if (link.targetType === "task") {
    const full = parseTaskRef(link.title)
    if (full !== null) {
      return { kind: "task", query: { slug: full.slug, projectId: null, number: full.number } }
    }
    if (placement.projectId === null) return null
    // `#34` reads in the project the text belongs to; only its number is used here.
    const short = parseTaskRef(link.title, placement.projectId)
    return short === null
      ? null
      : {
          kind: "task",
          query: {
            slug: null,
            projectId: placement.projectId as ProjectId,
            number: short.number,
          },
        }
  }
  if (!isPlaced(link)) return null
  const bracket =
    link.targetType !== "doc" || link.anchor === null
      ? null
      : parseTaskRef(linkText(link.title, link.anchor))
  if (bracket !== null) {
    return {
      kind: "bracket",
      query: { slug: bracket.slug, projectId: null, number: bracket.number },
    }
  }
  const item = parseItemRef(link.title)
  if (item !== null) {
    return {
      kind: "path",
      query: { slug: item.slug, projectId: null, number: null },
      rest: item.path,
    }
  }
  const slug =
    link.targetType === "file" || link.anchor !== null ? null : parseProjectRef(link.title)
  return slug === null ? null : { kind: "project", query: { slug, projectId: null, number: null } }
}

/** What one unresolved link resolves to in one source. */
type Resolution =
  | { readonly kind: "target"; readonly target: LinkTarget }
  | { readonly kind: "ambiguous" }
  | { readonly kind: "none" }

const NONE: Resolution = { kind: "none" }
const AMBIGUOUS: Resolution = { kind: "ambiguous" }

/** The one of `docs` closest to `placement`, ambiguous when two are as close, none for none. */
const closestOf = <T extends Titled>(
  docs: ReadonlyArray<T>,
  title: string,
  placement: Placement,
): T | "ambiguous" | undefined =>
  docs.length === 0 ? undefined : (closestTitled(docs, title, placement) ?? "ambiguous")

/**
 * Resolves the unresolved links of each source among what the actor can see, once, when the text
 * is stored: what a text names is then the same for everyone who may see the target, and a
 * target hidden from a reader shows without its name. Portable Markdown reads the same way:
 * - `engineering#34` and `#34` (in a project) in running text: the task, or plain text when no
 *   task the actor may see has that ref;
 * - `[[engineering#34]]`, `![[engineering#34]]`: the task when `engineering` is a project the actor
 *   may see (by slug or alias), whatever doc is titled `engineering`; else the heading `34`;
 * - `[[engineering/Guides/Onboarding]]`: a doc titled so whole first, then the doc (or else the
 *   item of a type named by its title, an event) named by the rest in that project at any depth,
 *   its folders matched from the end; two that answer ask for a longer path (`ambiguous`); then
 *   Obsidian's folder path;
 * - `[[Title]]`: a doc by title or alias, the closest to the source winning (the same folder, then
 *   the same project, then any), or else the one item of that name of a type named by its title
 *   (`ItemResolvers.namedByTitle`);
 * - `[[@Name]]` a person and `[[~name]]` a channel.
 * A link takes the target's title (a task link keeps the ref written), and an anchor naming a doc
 * heading by its text that heading's id. A name several items answer equally stays unresolved and
 * is listed in `ambiguous`; a name nothing answers stays unresolved. Projects the actor holds no
 * role on answer like none, in one query whatever the answer. One lookup of each kind for all
 * sources.
 */
export const resolveLinksIn = (sources: ReadonlyArray<LinkSource>) =>
  Effect.gen(function* () {
    const reads = yield* DocsReads
    const actor = yield* CurrentActor
    const open = sources.map((source) =>
      extractLinks(source.json).filter(
        (link) =>
          link.targetId === null &&
          link.title.length > 0 &&
          (!isPlaced(link) || (source.titles?.has(link.title) ?? true)),
      ),
    )
    const projectNames = sources.map((source, at) =>
      open[at]!.map((link) => projectNameOf(link, source.placement)),
    )
    const queries = projectNames.flat().flatMap((name) => (name === null ? [] : [name.query]))
    const hits =
      queries.length === 0 ? [] : yield* (yield* ProjectReads).findVisibleRefs(actor, queries)
    const hitAt = new Map(hits.map((hit) => [hit.at, hit]))
    let queryAt = 0
    const hitOf = projectNames.map((names) =>
      names.map((name) => (name === null ? undefined : hitAt.get(queryAt++))),
    )

    const titlesOf = (types: ReadonlyArray<string>) =>
      lookupTitles(
        open.flatMap((links) =>
          links.filter((link) => types.includes(link.targetType)).map((link) => link.title),
        ),
      )
    const docTitles = titlesOf(["doc", "file"])
    const placeTitles = titlesOf(["doc", "file", "folder"])
    const candidates =
      docTitles.length === 0 ? [] : yield* reads.listVisibleDocsTitled(actor, docTitles)
    const places =
      placeTitles.length === 0 ? [] : yield* reads.listVisiblePlacesTitled(actor, placeTitles)
    const titledDocs = (title: string) => candidates.filter((doc) => answersTo(doc, title))
    const inProject = (projectId: ProjectId, rest: string) =>
      candidates.filter((doc) => doc.projectId === projectId && answersTo(doc, rest))
    // Names that no visible doc answers may name an item of a type named by its title: anywhere
    // for `[[Title]]`, in the project for `[[engineering/Title]]`.
    const titleTypes = (yield* ItemResolvers).namedByTitle()
    const names: Array<{ readonly type: EntityType; readonly name: string }> = []
    for (const [at, links] of open.entries()) {
      for (const [index, link] of links.entries()) {
        const name = projectNames[at]![index]
        const hit = hitOf[at]![index]
        if (NAMED_TYPES[link.targetType] === true) {
          names.push({ type: link.targetType as EntityType, name: link.title })
        } else if (link.targetType === "folder") {
          // A folder's form (`[[Guides/]]`) names no item.
        } else if (name?.kind === "path" && hit !== undefined) {
          if (inProject(hit.projectId, name.rest).length === 0) {
            names.push(...titleTypes.map((type) => ({ type, name: name.rest })))
          }
        } else if (isPlaced(link) && titledDocs(link.title).length === 0) {
          names.push(...titleTypes.map((type) => ({ type, name: link.title })))
        }
      }
    }
    const named = new Map<string, ReadonlyArray<NamedTarget>>()
    for (const target of names.length === 0 ? [] : yield* findNamedTargets(actor, names)) {
      const key = nameKey(target.type, target.name)
      const seen = named.get(key) ?? []
      if (!seen.some((other) => other.id === target.id)) named.set(key, [...seen, target])
    }
    // The project of each item a path names, to keep those in the project it names.
    const pathItems = [
      ...new Set(
        open.flatMap((links, at) =>
          links.flatMap((link, index) => {
            const name = projectNames[at]![index]
            return name?.kind === "path" && hitOf[at]![index] !== undefined
              ? titleTypes.flatMap((type) =>
                  (named.get(nameKey(type, name.rest)) ?? []).map((item) => item.id),
                )
              : []
          }),
        ),
      ),
    ]
    const itemRefs = yield* resolveEntities(pathItems)

    const anchors = new Map<string, ReadonlyArray<DocAnchor>>()
    const docTarget = (link: LinkTarget, doc: TitledDocRow) =>
      Effect.gen(function* () {
        if (!anchors.has(doc.id)) anchors.set(doc.id, yield* reads.listAnchors(doc.id))
        return {
          kind: "target",
          target: {
            targetType: "doc",
            targetId: doc.id,
            title: doc.title,
            anchor: headingAnchor(link.anchor, anchors.get(doc.id) ?? []),
          },
        } satisfies Resolution
      })
    /** The one item of a type named by its title that `items` holds, by type order. */
    const namedItem = (
      link: LinkTarget,
      items: (type: EntityType) => ReadonlyArray<NamedTarget>,
    ) => {
      const type = titleTypes.find((candidate) => items(candidate).length > 0)
      if (type === undefined) return NONE
      const [hit, other] = items(type)
      if (other !== undefined) return AMBIGUOUS
      return {
        kind: "target",
        target: { targetType: type, targetId: hit!.id, title: hit!.title, anchor: null },
      } satisfies Resolution
    }
    /**
     * A doc, file or folder link from `placement`: a doc whose whole title is a path first; then
     * each kind in `KINDS` order, in the project a path names (two that answer there ask for a
     * longer path), then as Obsidian reads the text, the closest winning. Two as close at one kind
     * are ambiguous, and no later kind is asked.
     */
    const placed = (
      link: PlacedLink,
      name: ProjectName | null | undefined,
      hit: ProjectRefHit | undefined,
      placement: Placement,
    ) =>
      Effect.gen(function* () {
        if (name?.kind === "path" && link.targetType !== "folder") {
          const whole = candidates.filter((doc) => titledExactly(doc, link.title))
          const closest = closestOf(whole, link.title, placement)
          if (closest === "ambiguous") return AMBIGUOUS
          if (closest !== undefined) return yield* docTarget(link, closest)
        }
        const scopes =
          name?.kind === "path" && hit !== undefined
            ? [
                { project: hit, text: name.rest },
                { project: undefined, text: link.title },
              ]
            : [{ project: undefined, text: link.title }]
        for (const { project, text } of scopes) {
          for (const kind of KINDS[link.targetType]) {
            if (kind === "project") {
              if (name?.kind === "project" && hit !== undefined) {
                return {
                  kind: "target",
                  target: {
                    targetType: "project",
                    targetId: hit.projectId,
                    title: hit.slug,
                    anchor: null,
                  },
                } satisfies Resolution
              }
              continue
            }
            if (kind === "item") {
              const found = namedItem(link, (type) =>
                (named.get(nameKey(type, text)) ?? []).filter(
                  (item) =>
                    project === undefined || itemRefs[item.id]?.projectSlug === project.slug,
                ),
              )
              if (found !== NONE) return found
              continue
            }
            const rows: ReadonlyArray<TitledDocRow | TitledPlaceRow> = (
              kind === "doc" ? candidates : places.filter((row) => row.type === kind)
            ).filter(
              (row) =>
                (project === undefined || row.projectId === project.projectId) &&
                answersTo(row, text),
            )
            const one =
              project === undefined
                ? closestOf(rows, text, placement)
                : rows.length > 1
                  ? "ambiguous"
                  : rows[0]
            if (one === "ambiguous") return AMBIGUOUS
            if (one === undefined) continue
            if ("type" in one) {
              return {
                kind: "target",
                target: { targetType: one.type, targetId: one.id, title: one.title, anchor: null },
              } satisfies Resolution
            }
            return yield* docTarget(link, one)
          }
        }
        return NONE
      })

    return yield* Effect.forEach(sources, (source, at) =>
      Effect.gen(function* () {
        const decided = new Map<string, Resolution>()
        for (const [index, link] of open[at]!.entries()) {
          const key = unresolvedKey(link)
          if (decided.has(key)) continue
          const name = projectNames[at]![index]
          const hit = hitOf[at]![index]
          let resolution: Resolution = NONE
          if (name?.kind === "task" || (name?.kind === "bracket" && hit !== undefined)) {
            // A task link keeps the ref as written; its own text, if any, stays.
            if (hit?.taskId != null) {
              resolution = {
                kind: "target",
                target: {
                  targetType: "task",
                  targetId: hit.taskId,
                  title: linkText(link.title, link.anchor),
                  anchor: null,
                },
              }
            }
          } else if (NAMED_TYPES[link.targetType] === true) {
            const found = named.get(nameKey(link.targetType, link.title)) ?? []
            resolution =
              found.length > 1
                ? AMBIGUOUS
                : found[0] === undefined
                  ? NONE
                  : {
                      kind: "target",
                      target: {
                        targetType: link.targetType,
                        targetId: found[0].id,
                        title: found[0].title,
                        anchor: null,
                      },
                    }
          } else if (isPlaced(link)) {
            resolution = yield* placed(link, name, hit, source.placement)
          }
          decided.set(key, resolution)
        }

        const ambiguous = new Set<string>()
        let resolved = 0
        const standing = unresolvedCounts(source.previous)
        const json = mapLinks(source.json, (target) => {
          if (target.targetId !== null) return target
          const key = unresolvedKey(target)
          const resolution = decided.get(key)
          if (resolution === undefined) return target
          const left = standing.get(key) ?? 0
          if (left > 0) {
            standing.set(key, left - 1)
            return target
          }
          if (resolution.kind === "ambiguous") ambiguous.add(linkText(target.title, target.anchor))
          if (resolution.kind !== "target") return target
          resolved += 1
          return resolution.target
        })
        return {
          json: unlinkUnresolvedTasks(json),
          ambiguous: [...ambiguous],
          resolved,
        } satisfies ResolvedLinks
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
