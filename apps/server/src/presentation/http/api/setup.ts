/** Handlers for the `setup` API group. */
import { setupComponents } from "@audit/application/components/official"
import * as identityQueries from "@audit/application/identity/queries"
import { completeSetupWithToken } from "@audit/application/identity/setup"
import { Effect } from "effect"
import type { GroupHandlers } from "../contract/handlers.ts"
import { HttpExchange } from "../contract/exchange.ts"
import type { HandlerServices } from "../services.ts"

export const setupHandlers: GroupHandlers<"setup", HandlerServices> = {
  status: () => identityQueries.setupStatus,
  components: ({ query }) =>
    Effect.flatMap(Effect.service(HttpExchange), (exchange) =>
      setupComponents(query.locale, exchange.headers.get("accept-language")),
    ),
  complete: ({ payload }) => completeSetupWithToken(payload),
}
