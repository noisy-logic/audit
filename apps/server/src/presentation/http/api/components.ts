/**
 * Handlers for the `components`, `componentsAdmin`, `delegationsAdmin`, `componentSettings` and
 * `links` API groups.
 */
import * as components from "@audit/application/components/commands"
import {
  listDelegations,
  myDelegations,
  revokeAnyDelegation,
  revokeDelegation,
} from "@audit/application/components/services"
import * as links from "@audit/application/components/link-requests"
import { storeComponents } from "@audit/application/components/official"
import * as settings from "@audit/application/components/settings"
import { externalBacklinks } from "@audit/application/references"
import { Effect } from "effect"
import type { GroupHandlers } from "../contract/handlers.ts"
import { reauthProof } from "../contract/exchange.ts"
import type { HandlerServices, ServerServices } from "../services.ts"

export const componentsHandlers: GroupHandlers<"components", ServerServices> = {
  enabled: () => components.enabledComponents,
  delegations: () => myDelegations,
  revokeDelegation: ({ params }) => Effect.asVoid(revokeDelegation(params.delegationId)),
}

export const componentsAdminHandlers: GroupHandlers<"componentsAdmin", HandlerServices> = {
  list: () => components.listComponents,
  official: ({ query }) => storeComponents(query.locale),
  inspect: ({ payload }) => components.inspectBundled(payload.file),
  install: ({ payload }) =>
    Effect.flatMap(reauthProof, (proof) =>
      components.installBundled(payload.file, proof, {
        sha256: payload.sha256,
        permissions: payload.permissions,
      }),
    ),
  enable: ({ params }) =>
    Effect.flatMap(reauthProof, (proof) => components.enableComponent(params.id, proof)),
  disable: ({ params }) => components.disableComponent(params.id),
  uninstall: ({ params }) => components.uninstallComponent(params.id),
  purge: ({ params, payload }) => components.purgeComponent(params.id, payload.confirm),
  events: ({ params }) => components.componentBacklog(params.id),
  retryEvents: ({ params, payload }) =>
    components
      .retryComponentEvents(params.id, payload.eventId ?? null)
      .pipe(Effect.map((retried) => ({ retried }))),
}

export const delegationsAdminHandlers: GroupHandlers<"delegationsAdmin", ServerServices> = {
  list: ({ query }) => listDelegations(query.userId ?? null),
  revoke: ({ params }) => Effect.asVoid(revokeAnyDelegation(params.delegationId)),
}

export const componentSettingsHandlers: GroupHandlers<"componentSettings", ServerServices> = {
  workspace: ({ params }) => settings.componentSettingsView(params.id, { scope: "workspace" }),
  updateWorkspace: ({ params, payload }) =>
    settings.updateComponentSettings(params.id, { scope: "workspace" }, payload.values),
  mine: ({ params }) =>
    Effect.flatMap(settings.settingsOwner("me"), (owner) =>
      settings.componentSettingsView(params.id, owner),
    ),
  updateMine: ({ params, payload }) =>
    Effect.flatMap(settings.settingsOwner("me"), (owner) =>
      settings.updateComponentSettings(params.id, owner, payload.values),
    ),
  project: ({ params }) =>
    settings.componentSettingsView(params.id, { scope: "project", projectId: params.projectId }),
  updateProject: ({ params, payload }) =>
    settings.updateComponentSettings(
      params.id,
      { scope: "project", projectId: params.projectId },
      payload.values,
    ),
}

export const linksHandlers: GroupHandlers<"links", ServerServices> = {
  resolve: ({ payload }) => links.resolveLinks(payload.keys),
  preview: ({ payload }) => links.previewLinks(payload.addresses),
  search: ({ query }) =>
    links.searchLinks({
      componentId: query.component,
      linkId: query.link,
      query: query.q,
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    }),
  backlinks: ({ query }) => externalBacklinks(query.key),
}
