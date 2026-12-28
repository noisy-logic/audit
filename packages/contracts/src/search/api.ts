import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { CommandErrors } from "../errors.ts"
import { Authentication } from "../http.ts"
import {
  QuickQuery,
  RecordRecentInput,
  ReindexStatus,
  ReindexResult,
  SearchHit,
  SearchQuery,
  SearchResults,
} from "@audit/domain/search/schema"
import { EntityId } from "@audit/domain/ids"
import {
  BacklinkGroup,
  DocSwitchHit,
  DocSwitchQuery,
  EmbedContent,
  EntityRef,
  ReadEmbedsInput,
  ResolveEntitiesInput,
} from "@audit/domain/docs/schema"
import { ComponentSearchGroup, ComponentSearchQuery } from "@audit/domain/components/schema"

/** Full-text search with filters, quick find for the palette, the doc switcher and recent items. */
export const SearchApi = HttpApiGroup.make("search")
  .add(
    HttpApiEndpoint.get("search", "/api/search", {
      query: SearchQuery,
      success: SearchResults,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("quick", "/api/search/quick", {
      query: QuickQuery,
      success: Schema.Array(SearchHit),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("docs", "/api/search/docs", {
      query: DocSwitchQuery,
      success: Schema.Array(DocSwitchHit),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("components", "/api/search/components", {
      query: ComponentSearchQuery,
      success: Schema.Array(ComponentSearchGroup),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("reindex", "/api/search/reindex", {
      success: ReindexResult,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("reindexStatus", "/api/search/reindex", {
      success: ReindexStatus,
      error: CommandErrors,
    }),
  )
  .add(
    // Answers with the caller's recent items as `quick` with an empty query lists them, so the
    // list in view follows without being asked for again.
    HttpApiEndpoint.post("recordRecent", "/api/search/recent", {
      payload: RecordRecentInput,
      success: Schema.Array(SearchHit),
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)

/**
 * Entity lookups shared by every rich-text chip and the backlinks panel. Here beside search rather
 * than in docs' group: every page loads this file already, and a task's page, which lists its
 * backlinks, would load all of docs' contract for them.
 */
export const EntitiesApi = HttpApiGroup.make("entities")
  .add(
    HttpApiEndpoint.post("resolve", "/api/entities/resolve", {
      payload: ResolveEntitiesInput,
      success: Schema.Record(Schema.String, EntityRef),
      error: CommandErrors,
    }),
  )
  .add(
    /**
     * What each `![[…]]` embed shows the caller, in order: a doc's section or block, or a card.
     * Hidden, missing and deleted targets all answer `EmbedUnavailable`.
     */
    HttpApiEndpoint.post("embeds", "/api/entities/embeds", {
      payload: ReadEmbedsInput,
      success: Schema.Array(EmbedContent),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("backlinks", "/api/entities/:entityId/backlinks", {
      params: { entityId: EntityId },
      success: Schema.Array(BacklinkGroup),
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)
