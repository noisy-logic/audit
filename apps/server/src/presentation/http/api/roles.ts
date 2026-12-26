/** Handlers for the `roles` API group. */
import * as roles from "@audit/application/roles/commands"
import * as roleQueries from "@audit/application/roles/queries"
import { NotFound } from "@audit/domain/errors"
import { Effect } from "effect"
import type { GroupHandlers } from "../contract/handlers.ts"
import type { ServerServices } from "../services.ts"

/** The role as listed, after a change. */
const listed = (roleId: string) =>
  Effect.gen(function* () {
    const found = (yield* roleQueries.listRoles).find((role) => role.id === roleId)
    if (found === undefined) return yield* new NotFound({ entity: "role", id: roleId })
    return found
  })

export const rolesHandlers: GroupHandlers<"roles", ServerServices> = {
  permissions: () => roleQueries.listPermissions,
  list: () => roleQueries.listRoles,
  create: ({ payload }) => roles.createRole.execute(payload).pipe(Effect.flatMap(listed)),
  update: ({ params, payload }) =>
    roles.updateRole
      .execute({ roleId: params.roleId, ...payload })
      .pipe(Effect.andThen(listed(params.roleId))),
  delete: ({ params }) => roles.deleteRole.execute(params.roleId),
  confirm: ({ params }) =>
    roles.confirmRoleUpdate.execute(params.roleId).pipe(Effect.andThen(listed(params.roleId))),
  assignments: ({ query }) => roleQueries.listAssignments(query),
  assign: ({ payload }) => roles.assignRole.execute(payload),
  unassign: ({ params }) => roles.unassignRole.execute(params.assignmentId),
  effective: ({ params }) => roleQueries.effectivePermissions(params.userId),
}
