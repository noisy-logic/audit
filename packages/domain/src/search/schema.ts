import { Schema } from "effect"
import { EntityType } from "../entity.ts"
import { EntityId, ProjectId, UserId } from "../ids.ts"

/**
 * One search result. `snippet` is HTML-escaped; only `<mark>` and `</mark>` are real markup, so
 * the web client can render it as-is.
 */
export const SearchHit = Schema.Struct({
  entityId: EntityId,
  type: EntityType,
  title: Schema.String,
  snippet: Schema.String,
  url: Schema.String.annotate({
    description:
      "Where the hit opens in the web app: the page of a task, doc, project or channel; a folder as the docs explorer showing it, /docs?folder=<id> in the space or /p/<slug>/docs?folder=<id> in a project; a message's channel; a component's item at the page its component gives, under /x/<component id>/; a person as /dm/<id>; a workspace team as /admin/teams?team=<id> (left out for people who are not admins) (a project's team as its project settings); a file as /files/<id>, its preview served outside the app.",
  }),
  projectId: Schema.NullOr(ProjectId),
  updatedAt: Schema.Date,
})
export type SearchHit = typeof SearchHit.Type

export const SearchQuery = Schema.Struct({
  q: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  /** Comma-separated entity types; omitted searches every type the caller can read. */
  types: Schema.optionalKey(Schema.String),
  projectId: Schema.optionalKey(ProjectId),
  authorId: Schema.optionalKey(UserId),
  updatedFrom: Schema.optionalKey(Schema.Date),
  updatedTo: Schema.optionalKey(Schema.Date),
  mentionsMe: Schema.optionalKey(Schema.Literals(["true", "false"])),
  cursor: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(
    Schema.FiniteFromString.check(Schema.isBetween({ minimum: 1, maximum: 50 })),
  ),
})
export type SearchQuery = typeof SearchQuery.Type

export const SearchResults = Schema.Struct({
  hits: Schema.Array(SearchHit),
  nextCursor: Schema.NullOr(Schema.String),
})
export type SearchResults = typeof SearchResults.Type

/**
 * `engineering#34` and `engineering/onb` search only that project; `#34`, and `#` alone, search the
 * tasks of `projectId`, the project the text being written belongs to.
 */
export const QuickQuery = Schema.Struct({
  q: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  projectId: Schema.optionalKey(ProjectId),
})
export type QuickQuery = typeof QuickQuery.Type

/** Returned at once: the reindex runs as a background job. */
export const ReindexResult = Schema.Struct({ queued: Schema.Literal(true) })
export type ReindexResult = typeof ReindexResult.Type

/** Latest reindex request and completion, read from the trail. */
export const ReindexStatus = Schema.Struct({
  state: Schema.Literals(["idle", "queued", "done"]),
  requestedAt: Schema.NullOr(Schema.Date),
  completedAt: Schema.NullOr(Schema.Date),
  updated: Schema.NullOr(Schema.Number),
})
export type ReindexStatus = typeof ReindexStatus.Type

export const RecordRecentInput = Schema.Struct({ entityId: EntityId })
export type RecordRecentInput = typeof RecordRecentInput.Type
