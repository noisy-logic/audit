/**
 * Cross-references: mentions and links become rows in `references`, diffed in the same transaction
 * as the change that made them. Also cross-entity reads: resolving mention and link targets, and
 * backlinks into an entity or an external key. Invisible entities are masked (`restricted`,
 * untitled); soft-deleted ones are `deleted` to callers who could see them before deletion,
 * `restricted` to the rest. Where a target opens comes from its type's resolver (`itemRoutes`).
 */
import { type Actor, actorUserId, CurrentActor } from "@audit/domain/actor"
import type { BacklinkGroup, Backlink, EntityRef } from "@audit/domain/docs/schema"
import type { EntityType, ReferenceKind } from "@audit/domain/entity"
import type { EntityId, UserId } from "@audit/domain/ids"
import { isJsonNode } from "@audit/editor/json"
import { extractLinks, privateRefIds, refLabels, relabelRefs } from "@audit/editor/links"
import { extractMentions } from "@audit/editor/mentions"
import { addressesIn, parseExternalKey } from "@audit/domain/components/links"
import { Context, Effect } from "effect"
import { LinkDirectory } from "./components/links.ts"
import { ItemResolvers, itemRoutes } from "./items.ts"
import { emit } from "./trail.ts"

/**
 * What a reference points at: an entity, or (for an unresolved `[[Title]]` link, `targetId` null)
 * the title it names. `anchor` is a heading id or `^` and a block id in the target.
 */
export interface ReferenceTarget {
  readonly targetId: EntityId | null
  readonly anchor?: string | null
  readonly title?: string | null
  readonly snippet?: string
}

export interface StoredReference {
  readonly id: string
  readonly targetId: EntityId | null
  readonly anchor: string | null
  readonly title: string | null
  /** An `external` reference's key. */
  readonly key: string | null
  readonly snippet: string | null
}

export interface NewReference {
  readonly sourceId: EntityId
  readonly targetId: EntityId | null
  readonly targetAnchor: string | null
  /** Set only while unresolved (`targetId` null). */
  readonly targetTitle: string | null
  /** Set only on `external` references, which have neither id nor title. */
  readonly targetKey: string | null
  readonly kind: ReferenceKind
  readonly snippet: string | null
  readonly createdBy: UserId | null
}

export interface ReferencedEntity {
  readonly id: EntityId
  readonly type: EntityType
  readonly title: string
  readonly deletedAt: Date | null
}

/** Whose backlinks to list: an entity's, or an external target's by its key. */
export type BacklinkTarget = { readonly targetId: EntityId } | { readonly targetKey: string }

export interface BacklinkSource {
  readonly sourceId: EntityId
  readonly sourceType: EntityType
  readonly sourceTitle: string
  readonly kind: ReferenceKind
  readonly snippet: string | null
  readonly updatedAt: Date
  /** The project of the source, or of the task or doc a comment is on. */
  readonly projectKey: string | null
  /** A task source's number, or that of the task a comment is on. */
  readonly number: number | null
  /** A message's channel, and its name (null for direct messages). */
  readonly channelId: EntityId | null
  readonly channelName: string | null
  /** Who wrote a message or a comment. */
  readonly authorName: string | null
  /** The task or doc a comment is on. */
  readonly parentId: EntityId | null
  readonly parentType: EntityType | null
  readonly parentTitle: string | null
}

/**
 * What a wikilink names besides docs: a task by key, a person, a channel or an event by name (as
 * the portable export writes them: `[[ENG-1]]`, `[[@Name]]`, `[[~channel]]`, `[[Event title]]`).
 */
export type NamedTargetType = "task" | "user" | "channel" | "event"

/** An entity a written `[[ENG-142]]`, `[[@name]]`, `[[~channel]]` or event title may point at. */
export interface NamedTarget {
  readonly id: EntityId
  readonly type: NamedTargetType
  /** What the link names it by: the task key, the person's, channel's or event's name. */
  readonly name: string
  /** The entity's title, which the link stores as its last known title. */
  readonly title: string
}

export interface ReferenceStoreShape {
  /** The `kind` references from `sourceId`. */
  readonly listTargets: (
    sourceId: EntityId,
    kind: ReferenceKind,
  ) => Effect.Effect<ReadonlyArray<StoredReference>>
  /** The references of any of `kinds` from `sourceId`, each with its kind: one query. */
  readonly listTargetsOfKinds: (
    sourceId: EntityId,
    kinds: ReadonlyArray<ReferenceKind>,
  ) => Effect.Effect<ReadonlyArray<StoredReference & { readonly kind: ReferenceKind }>>
  /**
   * The existing ids among `ids` that `viewer` can see. People see live entities only; the system
   * sees every row, soft-deleted included.
   */
  readonly filterVisible: (
    viewer: Actor,
    ids: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyArray<EntityId>>
  /**
   * The ids among `ids` a reference from `viewer` may point at: ones they can see (as
   * `filterVisible`) whose type is linkable.
   */
  readonly filterLinkTargets: (
    viewer: Actor,
    ids: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyArray<EntityId>>
  /**
   * The ids among `ids` that `viewer` could see before they were deleted; the system, every row.
   */
  readonly filterFormerlyVisible: (
    viewer: Actor,
    ids: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyArray<EntityId>>
  /** Deletes the reference rows with these ids. */
  readonly deleteRows: (ids: ReadonlyArray<string>) => Effect.Effect<void>
  readonly insert: (rows: ReadonlyArray<NewReference>) => Effect.Effect<void>
  readonly updateSnippet: (id: string, snippet: string | null) => Effect.Effect<void>
  /** Entities with these ids, live or soft-deleted. */
  readonly findEntities: (
    ids: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyArray<ReferencedEntity>>
  /**
   * The keys among `keys` written (as `external` references) in a live source `viewer` can see:
   * one query, the same whether a key is written nowhere or only where `viewer` cannot read.
   */
  readonly readableKeys: (
    viewer: Actor,
    keys: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>>
  /** Live sources `viewer` can see that reference `target`, most recently updated first. */
  readonly listBacklinkSources: (
    viewer: Actor,
    target: BacklinkTarget,
  ) => Effect.Effect<ReadonlyArray<BacklinkSource>>
  /**
   * Live docs `viewer` can see holding an unresolved wikilink or embed whose title is `title`,
   * ignoring case.
   */
  readonly listUnresolvedSources: (
    viewer: Actor,
    title: string,
  ) => Effect.Effect<ReadonlyArray<EntityId>>
}

export class ReferenceStore extends Context.Service<ReferenceStore, ReferenceStoreShape>()(
  "@audit/application/ReferenceStore",
) {}

/** One reference's identity: its target (id, or title while unresolved) and anchor. */
const referenceIdentity = (target: {
  readonly targetId: EntityId | null
  readonly anchor?: string | null
  readonly title?: string | null
}) => `${target.targetId ?? `\u0000${target.title ?? ""}`}\u0000${target.anchor ?? ""}`

/**
 * Makes the `kind` references from `sourceId` exactly `targets`. Unknown target IDs are ignored;
 * unresolved targets (no id, a title) are kept as they name nothing the actor could not see.
 * Targets the content no longer names are removed even when the actor cannot see them: the
 * content is the source of truth, and dropping a row reveals nothing. Every target whose backlinks
 * changed (added, removed or re-snippeted) gets a `BacklinksChanged` event, so open backlink panels
 * refresh. Returns the newly added target IDs (for mention notifications).
 */
export const syncReferences = (
  sourceId: EntityId,
  kind: ReferenceKind,
  targets: ReadonlyArray<ReferenceTarget>,
  /** The `kind` rows already stored, when the caller read them (`listTargetsOfKinds`). */
  stored?: ReadonlyArray<StoredReference>,
) =>
  Effect.gen(function* () {
    const store = yield* ReferenceStore
    const actor = yield* CurrentActor
    const existing = stored ?? (yield* store.listTargets(sourceId, kind))
    const wanted = new Map(targets.map((target) => [referenceIdentity(target), target]))
    const current = new Map(existing.map((row) => [referenceIdentity(row), row]))

    const removed = [...current].filter(([key]) => !wanted.has(key)).map(([, row]) => row)
    if (removed.length > 0) yield* store.deleteRows(removed.map((row) => row.id))

    const candidates = [...wanted].filter(([key]) => !current.has(key)).map(([, target]) => target)
    const candidateIds = [
      ...new Set(
        candidates.flatMap((target) => (target.targetId === null ? [] : [target.targetId])),
      ),
    ]
    const visible = new Set<string>(
      candidateIds.length === 0 ? [] : yield* store.filterLinkTargets(actor, candidateIds),
    )
    const added = candidates.filter((target) =>
      target.targetId === null
        ? (target.title ?? "").length > 0
        : visible.has(target.targetId) && target.targetId !== sourceId,
    )
    if (added.length > 0) {
      yield* store.insert(
        added.map((target) => ({
          sourceId,
          targetId: target.targetId,
          targetAnchor: target.anchor ?? null,
          targetTitle: target.targetId === null ? (target.title ?? null) : null,
          targetKey: null,
          kind,
          snippet: target.snippet ?? null,
          createdBy: actorUserId(actor),
        })),
      )
    }

    const resnippeted: Array<EntityId | null> = []
    for (const [key, target] of wanted) {
      const row = current.get(key)
      if (row !== undefined && row.snippet !== (target.snippet ?? null)) {
        yield* store.updateSnippet(row.id, target.snippet ?? null)
        resnippeted.push(row.targetId)
      }
    }
    const changed = new Set<EntityId>()
    for (const targetId of [
      ...removed.map((row) => row.targetId),
      ...added.map((target) => target.targetId),
      ...resnippeted,
    ]) {
      if (targetId !== null) changed.add(targetId)
    }
    for (const targetId of changed) {
      yield* emit({
        _tag: "BacklinksChanged",
        entityId: targetId,
        projectId: null,
        actorId: null,
        version: null,
      })
    }
    return [
      ...new Set(added.flatMap((target) => (target.targetId === null ? [] : [target.targetId]))),
    ]
  })

/** Something outside the workspace a source points at: its provider's key and the URL written. */
export interface ExternalTarget {
  /** Canonical, such as `github:issue:<repo id>:12`. */
  readonly key: string
  readonly url: string
}

/**
 * Makes `sourceId`'s `external` references exactly `targets`, one per key (the first URL written
 * for it), leaving alone the stored ones `kept` names. Only the key and the URL are stored: what
 * the target is called and its state are the provider's to tell each viewer, so nothing here can
 * outlive a viewer's access to it.
 */
export const syncExternalReferences = (
  sourceId: EntityId,
  targets: ReadonlyArray<ExternalTarget>,
  kept: (key: string) => boolean = () => false,
) =>
  Effect.gen(function* () {
    const store = yield* ReferenceStore
    const actor = yield* CurrentActor
    const wanted = new Map<string, ExternalTarget>()
    for (const target of targets) if (!wanted.has(target.key)) wanted.set(target.key, target)
    const existing = (yield* store.listTargets(sourceId, "external")).filter(
      (row) => !kept(row.key ?? ""),
    )
    const current = new Map(existing.map((row) => [row.key ?? "", row]))
    const removed = existing.filter((row) => !wanted.has(row.key ?? ""))
    if (removed.length > 0) yield* store.deleteRows(removed.map((row) => row.id))
    const added = [...wanted.values()].filter((target) => !current.has(target.key))
    if (added.length > 0) {
      yield* store.insert(
        added.map((target) => ({
          sourceId,
          targetId: null,
          targetAnchor: null,
          targetTitle: null,
          targetKey: target.key,
          kind: "external",
          snippet: target.url,
          createdBy: actorUserId(actor),
        })),
      )
    }
    for (const [key, target] of wanted) {
      const row = current.get(key)
      if (row !== undefined && row.snippet !== target.url)
        yield* store.updateSnippet(row.id, target.url)
    }
  })

/**
 * Records the outside things `json` links to (`syncExternalReferences`), as the link providers
 * running here recognise them. Keys of a component not running here are left as they are: a
 * disabled provider keeps its references, and enabling it again brings them up to date.
 */
export const syncExternalLinks = (sourceId: EntityId, json: unknown) =>
  Effect.gen(function* () {
    const directory = yield* LinkDirectory
    // Nothing to recognise and nothing to keep in step: the common case costs no query.
    if (directory.providers().length === 0) return
    const targets = addressesIn(json).flatMap((address) => directory.match(address) ?? [])
    yield* syncExternalReferences(
      sourceId,
      targets,
      (key) => !directory.running(parseExternalKey(key)?.componentId ?? ""),
    )
  })

/** `@channel` and `@here`: their id is their name, not an entity. */
const isBroadcast = (mention: { readonly id: string; readonly type: string }) =>
  mention.id === mention.type

/**
 * Makes `sourceId`'s mention, wikilink and embed references exactly the ones in `json` (rich text:
 * a doc, a message, a description or a comment; `null` removes them all), each with its snippet.
 * Links into the source itself name no other entity and are left out. Unresolved links (a title,
 * no target) are recorded only for docs (`unresolved`), where creating a doc of that title resolves
 * them. Returns the newly mentioned target ids, for mention notifications.
 */
export const syncContentReferences = (
  sourceId: EntityId,
  json: unknown,
  options: { readonly unresolved?: boolean } = {},
) =>
  Effect.gen(function* () {
    const store = yield* ReferenceStore
    // One read of the stored rows for the three kinds; a save is on every message's path.
    const stored = yield* store.listTargetsOfKinds(sourceId, ["mention", "wikilink", "embed"])
    const ofKind = (kind: ReferenceKind) => stored.filter((row) => row.kind === kind)
    const added = yield* syncReferences(
      sourceId,
      "mention",
      extractMentions(json)
        .filter((mention) => !isBroadcast(mention))
        .map((mention) => ({ targetId: mention.id as EntityId, snippet: mention.snippet })),
      ofKind("mention"),
    )
    const links = extractLinks(json).filter(
      (link) =>
        link.targetId !== sourceId && (link.targetId !== null || options.unresolved === true),
    )
    for (const kind of ["wikilink", "embed"] as const) {
      yield* syncReferences(
        sourceId,
        kind,
        links
          .filter((link) => link.kind === kind)
          .map((link) => ({
            targetId: link.targetId as EntityId | null,
            anchor: link.anchor,
            title: link.title,
            snippet: link.snippet,
          })),
        ofKind(kind),
      )
    }
    yield* syncExternalLinks(sourceId, json)
    return added
  })

/**
 * Entity refs for the given ids, keyed by id. Ids the caller cannot see and ids that do not exist
 * get the same `restricted` ref, so the answer never tells whether an invisible id exists.
 */
export const resolveEntities = (ids: ReadonlyArray<EntityId>) =>
  Effect.gen(function* () {
    const store = yield* ReferenceStore
    const actor = yield* CurrentActor
    const out: Record<string, EntityRef> = {}
    if (ids.length === 0) return out
    const rows = yield* store.findEntities(ids)
    const visibleIds = new Set<string>(yield* store.filterVisible(actor, ids))
    // A soft-deleted entity shows as deleted (with its type, never its title) only to callers who
    // could see it before it was deleted; to everyone else it is indistinguishable from restricted.
    const deletedIds = rows.filter((row) => row.deletedAt !== null).map((row) => row.id)
    const formerlySeen =
      deletedIds.length === 0 ? [] : yield* store.filterFormerlyVisible(actor, deletedIds)
    const formerlyVisibleIds = new Set<string>(formerlySeen)
    const routeById = yield* itemRoutes(rows.filter((row) => visibleIds.has(row.id)))
    const rowById = new Map(rows.map((row) => [row.id, row]))
    for (const id of new Set(ids)) {
      const row = rowById.get(id)
      if (row === undefined) {
        out[id] = { id, restricted: true, deleted: false }
        continue
      }
      if (visibleIds.has(row.id)) {
        const route = routeById.get(row.id)
        const key =
          route?.projectKey != null && route.number != null
            ? `${route.projectKey}-${route.number}`
            : undefined
        out[id] = {
          id,
          type: row.type,
          title: route?.title ?? row.title,
          ...(route?.href == null ? {} : { href: route.href }),
          ...(key === undefined ? {} : { key }),
          ...(route?.projectKey == null ? {} : { projectKey: route.projectKey }),
          ...(route?.number == null ? {} : { number: route.number }),
          ...(route?.startsAt == null ? {} : { startsAt: route.startsAt.toISOString() }),
          ...(route?.channelId == null ? {} : { channelId: route.channelId as EntityId }),
          restricted: false,
          deleted: false,
        }
      } else if (formerlyVisibleIds.has(row.id)) {
        out[id] = { id, type: row.type, restricted: false, deleted: true }
      } else {
        out[id] = { id, restricted: true, deleted: false }
      }
    }
    return out
  })

/**
 * What a backlink row is called. Messages and comments have no title of their own: a message is
 * `#channel · author` (the author alone in a direct message), a comment the task (`KEY-n title`)
 * or doc it is on.
 */
const backlinkTitle = (row: BacklinkSource): string => {
  if (row.sourceType === "message") {
    const author = row.authorName ?? ""
    return row.channelName === null || row.channelName === ""
      ? author
      : `#${row.channelName}${author === "" ? "" : ` · ${author}`}`
  }
  if (row.sourceType === "comment" && row.parentTitle !== null) {
    return row.parentType === "task" && row.projectKey !== null && row.number !== null
      ? `${row.projectKey}-${row.number} ${row.parentTitle}`
      : row.parentTitle
  }
  return row.sourceTitle
}

/**
 * Live sources the caller can see that reference `target`, grouped by source type. Each source is
 * listed once, with every kind of reference it makes (a doc that links and embeds the target is one
 * item with both kinds), the snippet of its most recent one and where it opens.
 */
const groupBacklinks = (target: BacklinkTarget) =>
  Effect.gen(function* () {
    const store = yield* ReferenceStore
    const actor = yield* CurrentActor
    const rows = yield* store.listBacklinkSources(actor, target)
    const routes = yield* itemRoutes(
      rows.map((row) => ({ id: row.sourceId, type: row.sourceType })),
    )
    const sources = new Map<
      string,
      { readonly row: BacklinkSource; readonly kinds: ReferenceKind[] }
    >()
    for (const row of rows) {
      const listed = sources.get(row.sourceId)
      if (listed === undefined) sources.set(row.sourceId, { row, kinds: [row.kind] })
      else if (!listed.kinds.includes(row.kind)) listed.kinds.push(row.kind)
    }
    const groups = new Map<string, Backlink[]>()
    for (const { row, kinds } of sources.values()) {
      const route = routes.get(row.sourceId)
      const item: Backlink = {
        sourceId: row.sourceId,
        sourceType: row.sourceType,
        sourceTitle: route?.title ?? backlinkTitle(row),
        kinds,
        snippet: row.snippet ?? "",
        updatedAt: row.updatedAt,
        ...(route?.href == null ? {} : { href: route.href }),
        ...(row.projectKey === null ? {} : { projectKey: row.projectKey }),
        ...(row.number === null ? {} : { number: row.number }),
        ...(row.channelId === null ? {} : { channelId: row.channelId }),
        ...(row.authorName === null ? {} : { authorName: row.authorName }),
        ...(row.parentId === null ? {} : { parentId: row.parentId }),
        ...(row.parentType === null ? {} : { parentType: row.parentType }),
      }
      groups.set(row.sourceType, [...(groups.get(row.sourceType) ?? []), item])
    }
    return [...groups].map(([type, items]): BacklinkGroup => ({ type, items }))
  })

/** Backlinks into `entityId` (`groupBacklinks`); none when the caller cannot see it. */
export const backlinks = (entityId: EntityId) =>
  Effect.gen(function* () {
    const store = yield* ReferenceStore
    const [target] = yield* store.filterVisible(yield* CurrentActor, [entityId])
    if (target === undefined) return []
    return yield* groupBacklinks({ targetId: entityId })
  })

/**
 * Backlinks into an external target by its key (`groupBacklinks`): the sources the caller can see
 * that name it. The key itself reveals nothing a visible source does not already hold.
 */
export const externalBacklinks = (key: string) => groupBacklinks({ targetKey: key })

/**
 * Live entities `viewer` can see that wikilinks name: tasks by key (`ENG-142`), people, channels
 * (not DMs) and event series by name, compared ignoring case. Each type's resolver finds the
 * candidates; one visibility check keeps the ones `viewer` may see.
 */
export const findNamedTargets = (
  viewer: Actor,
  names: ReadonlyArray<{ readonly type: NamedTargetType; readonly name: string }>,
) =>
  Effect.gen(function* () {
    const resolvers = yield* ItemResolvers
    const byType = new Map<NamedTargetType, Set<string>>()
    for (const { type, name } of names) {
      const lower = name.toLowerCase()
      const set = byType.get(type)
      if (set === undefined) byType.set(type, new Set([lower]))
      else set.add(lower)
    }
    const found = yield* Effect.forEach([...byType], ([type, wanted]) => {
      const named = resolvers.forType(type)?.named
      return named === undefined
        ? Effect.succeed([])
        : Effect.map(named(type, [...wanted]), (items) =>
            items.map((item): NamedTarget => ({ ...item, type })),
          )
    })
    const candidates = found.flat()
    if (candidates.length === 0) return []
    const store = yield* ReferenceStore
    const visible = new Set<string>(
      yield* store.filterVisible(viewer, [...new Set(candidates.map((item) => item.id))]),
    )
    return candidates.filter((item) => visible.has(item.id))
  })

/*
 * Titles of restricted targets in stored rich text follow one rule.
 *
 * - Reading: every read that returns stored rich text masks it for the reader (`maskRichTexts`):
 *   a mention, wikilink or embed whose target they may not see keeps its id and shows no alias and
 *   a placeholder title (empty in API answers, `HIDDEN_TITLE` in files), exports included. Plain
 *   text derived once for every reader (search text, snippets, AI chunks, previews) never holds a
 *   private title (`jsonToSharedText`, `plainText`).
 * - Writing: a title or alias of a target hidden from the writer is never taken from what they
 *   sent. It is restored only for a link that the previous version of that same text had
 *   (`restoreHiddenTitles`); any other link to a target they cannot see (a guessed id) is stored
 *   without its title or alias, reading `HIDDEN_TITLE`. Doc content is shared editing state: ids
 *   the doc did not reference and the writer cannot see lose their target (`vetLinkTargets`), and
 *   the open doc's editing state is the one place a title reaches readers unmasked: a link keeps
 *   the title its writer gave it for everyone who opens the doc it is in.
 * - Copying on the server (a thread into a doc, a version restore, a message into a task): the
 *   copy is written by the person acting, through the same rule, so it holds no title they could
 *   not read in the source.
 */

/** What exported files show for a link or mention whose target the exporter may not see. */
export const HIDDEN_TITLE = "Restricted item"

/**
 * The ids among `ids` whose titles the actor may not see: entities they cannot see now and could
 * not see before deletion, and ids naming nothing. The rule entity chips follow (`resolveEntities`).
 */
const hiddenAmong = (ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (ids.length === 0) return new Set<string>()
    const store = yield* ReferenceStore
    const actor = yield* CurrentActor
    const seen = new Set<string>(yield* store.filterFormerlyVisible(actor, ids as EntityId[]))
    return new Set(ids.filter((id) => !seen.has(id)))
  })

/**
 * Rich text as the actor may read it: every mention, wikilink and embed whose target they may not
 * see (`hiddenAmong`) keeps its target id but shows no alias and `placeholder` as its title or
 * label (empty for the API, whose chips read "Restricted item"; `HIDDEN_TITLE` in files). Every
 * read that returns stored rich text passes through here; values that are not documents are
 * returned as they are. One visibility query for the whole batch.
 */
export const maskRichTexts = <T>(values: ReadonlyArray<T>, placeholder = "") =>
  Effect.gen(function* () {
    const hidden = yield* hiddenAmong([...new Set(values.flatMap(privateRefIds))])
    if (hidden.size === 0) return values
    return values.map((value) =>
      isJsonNode(value)
        ? (relabelRefs(value, (ref) =>
            hidden.has(ref.id) ? { label: placeholder, alias: null } : undefined,
          ) as T)
        : value,
    )
  })

/** One rich text as the actor may read it (`maskRichTexts`). */
export const maskRichText = <T>(value: T, placeholder = "") =>
  maskRichTexts([value], placeholder).pipe(Effect.map((masked) => masked[0] as T))

/** `items` with their rich text fields `keys` as the actor may read them, in one query. */
export const maskRichFields = <T, K extends keyof T>(
  items: ReadonlyArray<T>,
  keys: ReadonlyArray<K>,
) =>
  Effect.gen(function* () {
    const values = items.flatMap((item) => keys.map((key) => item[key]))
    const masked = yield* maskRichTexts(values)
    if (masked === values) return items
    return items.map((item, index) => {
      const out: Record<PropertyKey, unknown> = { ...(item as object) }
      keys.forEach((key, at) => {
        out[key] = masked[index * keys.length + at]
      })
      return out as T
    })
  })

export interface RestoreOptions {
  /**
   * Restore the title `previous` stored rather than the target's current one: doc content is
   * shared editing state, so a restore must not bring in a title its editors never had.
   */
  readonly storedTitles?: boolean
}

/**
 * Rich text a writer sent (or the server copies for them), with what they could not see put back
 * (the write rule above): a mention or link to a target hidden from them came to them masked
 * (`maskRichTexts`). When `previous` (the stored version of this same text) links that target,
 * it is stored with the target's current title, never with what the writer sent, and with the
 * alias it had there; links to one target are matched in document order, and a copy beyond the
 * stored ones takes the last stored alias. Any other link to a target they cannot see, or to an id
 * naming nothing, is stored as `HIDDEN_TITLE` (a link must show some text) with no alias. Runs
 * before the text is cleaned.
 */
export const restoreHiddenTitles = (
  raw: unknown,
  previous?: unknown,
  { storedTitles = false }: RestoreOptions = {},
) =>
  Effect.gen(function* () {
    if (!isJsonNode(raw)) return raw
    const hidden = yield* hiddenAmong(privateRefIds(raw))
    if (hidden.size === 0) return raw
    const stored = isJsonNode(previous) ? refLabels(previous) : new Map<string, never>()
    const known = [...hidden].filter((id) => stored.has(id))
    const store = yield* ReferenceStore
    const titles = new Map<string, string>(
      known.length === 0 || storedTitles
        ? []
        : (yield* store.findEntities(known as EntityId[])).map((row) => [row.id, row.title]),
    )
    return relabelRefs(raw, (ref, occurrence) => {
      if (!hidden.has(ref.id)) return undefined
      const before = stored.get(ref.id)
      if (before === undefined) return { label: HIDDEN_TITLE, alias: null }
      const match = before[Math.min(occurrence, before.length - 1)]
      const label = storedTitles ? match?.label : titles.get(ref.id)
      if (label === undefined) return { label: HIDDEN_TITLE, alias: null }
      return { label, alias: match?.alias ?? null }
    })
  })
