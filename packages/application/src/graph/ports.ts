/**
 * Reads behind the graph. Every read that returns entities takes the viewer
 * and returns only live entities the viewer can see; edge and tag reads take ids the caller has
 * already checked.
 */
import type { Actor } from "@audit/domain/actor"
import type { EntityType, ReferenceKind } from "@audit/domain/entity"
import type { EntityId, FolderId, ProjectId } from "@audit/domain/ids"
import { Context, type Effect } from "effect"

/** A live entity the viewer can see, with what its route needs. */
export interface GraphEntityRow {
  readonly id: EntityId
  readonly type: EntityType
  readonly title: string
  readonly projectSlug: string | null
  /** A task's number in its project. */
  readonly number: number | null
}

/** A reference between two live entities. */
export interface GraphEdgeRow {
  readonly sourceId: EntityId
  readonly targetId: EntityId
  readonly kind: ReferenceKind
}

export interface EntityTagRow {
  readonly entityId: EntityId
  readonly path: string
}

/** Which entities a global graph starts from. */
export interface GraphScope {
  /** A project, or `null` for the whole workspace. */
  readonly projectId: ProjectId | null
  readonly types: ReadonlyArray<EntityType>
  /** Only what is inside this folder, at any depth. */
  readonly folder: FolderId | null
  /** Only entities carrying this tag or one of its sub-tags. */
  readonly tag: string | null
  /** Only entities last updated at or after `from` and before `until`. */
  readonly from: Date | null
  readonly until: Date | null
}

export interface GraphReadsShape {
  /** The live entities among `ids` that `viewer` can see. */
  readonly listEntities: (
    viewer: Actor,
    ids: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyArray<GraphEntityRow>>
  /**
   * Live entities in `scope` that `viewer` can see, the most linked first (then the most recently
   * updated), at most `limit`.
   */
  readonly listScope: (
    viewer: Actor,
    scope: GraphScope,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<GraphEntityRow>>
  /** References from or to any of `ids` whose source and target are both live. */
  readonly listEdges: (ids: ReadonlyArray<EntityId>) => Effect.Effect<ReadonlyArray<GraphEdgeRow>>
  /** The tags of `ids`. */
  readonly listTagsOf: (ids: ReadonlyArray<EntityId>) => Effect.Effect<ReadonlyArray<EntityTagRow>>
  /** Live entities `viewer` can see that carry one of `paths` (exactly), at most `limit`. */
  readonly listTagged: (
    viewer: Actor,
    paths: ReadonlyArray<string>,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<EntityTagRow>>
}

export class GraphReads extends Context.Service<GraphReads, GraphReadsShape>()(
  "@audit/application/GraphReads",
) {}
