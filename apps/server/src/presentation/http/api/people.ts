/** Handlers for the `people` API group. */
import * as peopleCommands from "@audit/application/people/commands"
import { Effect } from "effect"
import type { GroupHandlers } from "../contract/handlers.ts"
import { requireProof } from "../contract/exchange.ts"
import type { HandlerServices } from "../services.ts"

export const peopleHandlers: GroupHandlers<"people", HandlerServices> = {
  // Handing the workspace over is the largest grant there is: a fresh proof first.
  transferOwnership: ({ params }) =>
    requireProof("roles.manage").pipe(
      Effect.andThen(peopleCommands.transferOwnership.execute({ userId: params.userId })),
    ),
  deleteMember: ({ params }) => peopleCommands.deleteMember.execute(params.userId),
  // A GET never carries an Idempotency-Key, so the key-reuse ValidationError cannot happen.
  exportMine: () =>
    peopleCommands.exportMine
      .execute(undefined)
      .pipe(Effect.catchTags({ NotFound: Effect.die, ValidationError: Effect.die })),
}
