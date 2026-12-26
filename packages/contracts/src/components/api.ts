import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { ComponentId } from "@audit/domain/components/manifest"
import {
  ComponentAdminList,
  ComponentDelegation,
  EnabledComponent,
  InstallBundledInput,
  InstalledComponent,
  PurgeComponentInput,
  ReauthProof,
} from "@audit/domain/components/schema"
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
 * Installing and managing components; the workspace owner only. Installing (or updating) and
 * enabling need the owner's password again. Uploads are a multipart route,
 * `POST /api/admin/components/upload`, refused unless the server sets `COMPONENT_UPLOADS=true`.
 */
export const ComponentsAdminApi = HttpApiGroup.make("componentsAdmin")
  .add(
    HttpApiEndpoint.get("list", "/api/admin/components", {
      success: ComponentAdminList,
      error: [Forbidden],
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
      payload: ReauthProof,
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
  .middleware(Authentication)
