/** Handlers for the `members` API group. */
import * as identity from "@audit/application/identity/commands"
import * as identityQueries from "@audit/application/identity/queries"
import type { GroupHandlers } from "../contract/handlers.ts"
import { Effect } from "effect"
import { requireProof } from "../contract/exchange.ts"
import type { HandlerServices } from "../services.ts"

export const membersHandlers: GroupHandlers<"members", HandlerServices> = {
  list: () => identityQueries.listMembers,
  // A built-in role is a role: changing one needs the same fresh proof as role management.
  changeRole: ({ payload }) =>
    requireProof("roles.manage").pipe(Effect.andThen(identity.changeRole.execute(payload))),
  deactivate: ({ params }) => identity.deactivateMember.execute(params.userId),
  reactivate: ({ params }) => identity.reactivateMember.execute(params.userId),
  revokeSessions: ({ params }) => identity.revokeSessions.execute(params.userId),
  resetTwoFactor: ({ params }) => identity.resetTwoFactor.execute(params.userId),
  passwordResetLink: ({ params }) => identity.createPasswordResetLink.execute(params.userId),
}
