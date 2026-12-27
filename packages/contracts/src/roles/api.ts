import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { UserId, Uuid } from "@audit/domain/ids"
import {
  AssignRoleInput,
  CreateRoleInput,
  EffectivePermissions,
  PermissionInfo,
  Role,
  RoleAssignment,
  RoleAssignmentId,
  RoleAssignmentsQuery,
  RoleChanges,
  RoleId,
} from "@audit/domain/roles/schema"
import { CommandErrors, Forbidden, NotFound } from "../errors.ts"
import { Authentication } from "../http.ts"

const customRoleParams = { params: { roleId: Uuid } }

/**
 * Permissions and roles: the catalogue, custom roles, and who holds which role where. Everything
 * here needs `roles.manage` (the owner and admins), except a person's own effective permissions;
 * confirming a component's widened role needs `components.manage` (the owner). Nobody can give,
 * through a role or an assignment, a permission they do not hold.
 */
export const RolesApi = HttpApiGroup.make("roles")
  .add(
    HttpApiEndpoint.get("permissions", "/api/permissions", {
      success: Schema.Array(PermissionInfo),
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.get("list", "/api/roles", {
      success: Schema.Array(Role),
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.post("create", "/api/roles", {
      payload: CreateRoleInput,
      success: Role,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.patch("update", "/api/roles/:roleId", {
      ...customRoleParams,
      payload: RoleChanges,
      success: Role,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.delete("delete", "/api/roles/:roleId", {
      ...customRoleParams,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("confirm", "/api/roles/:roleId/confirm", {
      params: { roleId: RoleId },
      success: Role,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("assignments", "/api/role-assignments", {
      query: RoleAssignmentsQuery,
      success: Schema.Array(RoleAssignment),
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.post("assign", "/api/role-assignments", {
      payload: AssignRoleInput,
      success: RoleAssignment,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.delete("unassign", "/api/role-assignments/:assignmentId", {
      params: { assignmentId: RoleAssignmentId },
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("effective", "/api/members/:userId/permissions", {
      params: { userId: UserId },
      success: EffectivePermissions,
      error: [Forbidden, NotFound],
    }),
  )
  .middleware(Authentication)
