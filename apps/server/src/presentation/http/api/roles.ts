/** Handlers for the `roles` API group. */
import * as roles from "@audit/application/roles/commands"
import * as roleQueries from "@audit/application/roles/queries"
import { NotFound } from "@audit/domain/errors"
import { Effect } from "effect"
import type { GroupHandlers } from "../contract/handlers.ts"
import { requireProof } from "../contract/exchange.ts"
import type { HandlerServices } from "../services.ts"

/** Role management needs a fresh proof that it is the person (`roles.manage`). */
const confirmed = requireProof("roles.manage")

/** The role as listed, after a change. */
const listed = (roleId: string) =>
  Effect.gen(function* () {
    const found = (yield* roleQueries.listRoles).find((role) => role.id === roleId)
    if (found === undefined) return yield* new NotFound({ entity: "role", id: roleId })
    return found
  })

export const rolesHandlers: GroupHandlers<"roles", HandlerServices> = {
  permissions: () => roleQueries.listPermissions,
  list: () => roleQueries.listRoles,
  create: ({ payload }) =>
    confirmed.pipe(Effect.andThen(roles.createRole.execute(payload)), Effect.flatMap(listed)),
  update: ({ params, payload }) =>
    confirmed.pipe(
      Effect.andThen(roles.updateRole.execute({ roleId: params.roleId, ...payload })),
      Effect.andThen(listed(params.roleId)),
    ),
  delete: ({ params }) => confirmed.pipe(Effect.andThen(roles.deleteRole.execute(params.roleId))),
  confirm: ({ params }) =>
    roles.confirmRoleUpdate.execute(params.roleId).pipe(Effect.andThen(listed(params.roleId))),
  assignments: ({ query }) => roleQueries.listAssignments(query),
  assign: ({ payload }) => confirmed.pipe(Effect.andThen(roles.assignRole.execute(payload))),
  unassign: ({ params }) =>
    confirmed.pipe(Effect.andThen(roles.unassignRole.execute(params.assignmentId))),
  effective: ({ params }) => roleQueries.effectivePermissions(params.userId),
}
