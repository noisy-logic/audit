import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { ComponentId } from "@audit/domain/components/manifest"
import { EntityId } from "@audit/domain/ids"
import {
  ComponentAdminList,
  ComponentDelegation,
  DelegationsQuery,
  ComponentBacklog,
  ComponentConsent,
  EnabledComponent,
  InspectBundledInput,
  OfficialComponents,
  OfficialComponentsQuery,
  InstallBundledInput,
  InstalledComponent,
  PurgeComponentInput,
  RetryComponentEventsInput,
} from "@audit/domain/components/schema"
import { BacklinkGroup } from "@audit/domain/docs/schema"
import { ProjectId } from "@audit/domain/ids"
import {
  LinkBacklinksQuery,
  LinkPreview,
  LinkSearchQuery,
  LinkSearchResult,
  PreviewLinksInput,
  ResolvedLinks,
  ResolveLinksInput,
} from "@audit/domain/components/links"
import { ComponentSettingsView, UpdateComponentSettings } from "@audit/domain/components/settings"
import { CommandErrors, Forbidden } from "../errors.ts"
import { Authentication } from "../http.ts"

/**
 * The components running on the server, as the web client loads them, and the signed-in person's
 * delegations to them. A component's own routes live under `/api/components/<id>/…`, outside this
 * contract.
 */
export const ComponentsApi = HttpApiGroup.make("components")
  .add(
    HttpApiEndpoint.get("enabled", "/api/components", {
      success: Schema.Array(EnabledComponent),
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.get("delegations", "/api/delegations", {
      success: Schema.Array(ComponentDelegation),
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.post("revokeDelegation", "/api/delegations/:delegationId/revoke", {
      params: { delegationId: Schema.String },
      success: Schema.Void,
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)

const idParams = { params: { id: ComponentId } }

/**
 * Installing and managing components; the workspace owner only. A package is inspected first
 * (`inspect`): its manifest, hash and permissions, each explained. Installing (or updating) then
 * takes that `sha256` and the `permissions` the owner accepted, and with enabling needs a
 * `Reauth-Proof` header (`POST /api/auth/reauthenticate`, `components.manage`). Uploads are
 * multipart routes, `POST /api/admin/components/upload/inspect` (`file`) and
 * `POST /api/admin/components/upload` (`file`, `sha256`, `permissions` comma-separated), refused
 * unless the server sets `COMPONENT_UPLOADS=true`.
 */
export const ComponentsAdminApi = HttpApiGroup.make("componentsAdmin")
  .add(
    HttpApiEndpoint.get("list", "/api/admin/components", {
      success: ComponentAdminList,
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.get("official", "/api/admin/components/official", {
      query: OfficialComponentsQuery,
      success: OfficialComponents,
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.post("inspect", "/api/admin/components/inspect", {
      payload: InspectBundledInput,
      success: ComponentConsent,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("install", "/api/admin/components/install", {
      payload: InstallBundledInput,
      success: InstalledComponent,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("enable", "/api/admin/components/:id/enable", {
      ...idParams,
      success: InstalledComponent,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("disable", "/api/admin/components/:id/disable", {
      ...idParams,
      success: InstalledComponent,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("uninstall", "/api/admin/components/:id/uninstall", {
      ...idParams,
      success: InstalledComponent,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("purge", "/api/admin/components/:id/purge", {
      ...idParams,
      payload: PurgeComponentInput,
      success: Schema.Void,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("events", "/api/admin/components/:id/events", {
      ...idParams,
      success: ComponentBacklog,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("retryEvents", "/api/admin/components/:id/events/retry", {
      ...idParams,
      payload: RetryComponentEventsInput,
      success: Schema.Struct({ retried: Schema.Int }),
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)

/**
 * Delegations of anyone in the workspace, for someone who manages members: one person's
 * (`userId`) or everyone's, and revoking any of them. People list and revoke their own through
 * `components` (`/api/delegations`).
 */
export const DelegationsAdminApi = HttpApiGroup.make("delegationsAdmin")
  .add(
    HttpApiEndpoint.get("list", "/api/admin/delegations", {
      query: DelegationsQuery,
      success: Schema.Array(ComponentDelegation),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("revoke", "/api/admin/delegations/:delegationId/revoke", {
      params: { delegationId: EntityId },
      success: Schema.Void,
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)

/**
 * Links to things outside Audit, for the signed-in person: what they may see of a batch of keys
 * written in places they can read (rate limited, at most 100 keys, each provider cut off at its
 * time limit), cards for addresses they are writing, the link picker, and the sources naming a key
 * that they may see. Card avatars load from `GET /api/links/image/<token>`, outside this contract.
 */
export const LinksApi = HttpApiGroup.make("links")
  .add(
    HttpApiEndpoint.post("resolve", "/api/links/resolve", {
      payload: ResolveLinksInput,
      success: ResolvedLinks,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("preview", "/api/links/preview", {
      payload: PreviewLinksInput,
      success: Schema.Array(LinkPreview),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("search", "/api/links/search", {
      query: LinkSearchQuery,
      success: Schema.Array(LinkSearchResult),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("backlinks", "/api/links/backlinks", {
      query: LinkBacklinksQuery,
      success: Schema.Array(BacklinkGroup),
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)

const settingsPayload = { payload: UpdateComponentSettings }

/**
 * A component's settings forms: the workspace's (workspace settings right; the owner for a
 * component that runs before sign-in), the signed-in person's own (`me`) and a project's (its
 * settings right). Secret fields are never sent back, only whether they are set.
 */
export const ComponentSettingsApi = HttpApiGroup.make("componentSettings")
  .add(
    HttpApiEndpoint.get("workspace", "/api/component-settings/:id/workspace", {
      ...idParams,
      success: ComponentSettingsView,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.put("updateWorkspace", "/api/component-settings/:id/workspace", {
      ...idParams,
      ...settingsPayload,
      success: ComponentSettingsView,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("mine", "/api/component-settings/:id/me", {
      ...idParams,
      success: ComponentSettingsView,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.put("updateMine", "/api/component-settings/:id/me", {
      ...idParams,
      ...settingsPayload,
      success: ComponentSettingsView,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("project", "/api/component-settings/:id/projects/:projectId", {
      params: { id: ComponentId, projectId: ProjectId },
      success: ComponentSettingsView,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.put("updateProject", "/api/component-settings/:id/projects/:projectId", {
      params: { id: ComponentId, projectId: ProjectId },
      ...settingsPayload,
      success: ComponentSettingsView,
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)
