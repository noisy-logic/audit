/** Handlers for the `components`, `componentsAdmin` and `delegationsAdmin` API groups. */
import * as components from "@audit/application/components/commands"
import {
  listDelegations,
  myDelegations,
  revokeAnyDelegation,
  revokeDelegation,
} from "@audit/application/components/services"
import { Effect } from "effect"
import type { GroupHandlers } from "../contract/handlers.ts"
import type { ServerServices } from "../services.ts"

export const componentsHandlers: GroupHandlers<"components", ServerServices> = {
  enabled: () => components.enabledComponents,
  delegations: () => myDelegations,
  revokeDelegation: ({ params }) => revokeDelegation.execute({ delegationId: params.delegationId }),
}

export const componentsAdminHandlers: GroupHandlers<"componentsAdmin", ServerServices> = {
  list: () => components.listComponents,
  install: ({ payload }) => components.installBundled(payload.file, payload),
  enable: ({ params, payload }) => components.enableComponent(params.id, payload),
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
  revoke: ({ params }) => revokeAnyDelegation.execute({ delegationId: params.delegationId }),
}
