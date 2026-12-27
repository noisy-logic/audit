/**
 * What the owner is shown and must accept before a package runs: each permission it asks for with
 * its meaning in every language, and how permissions are enforced (checked by the host API, not a
 * sandbox). The texts live in the catalogs (`component.permission.<permission>.title`).
 */
import type { ComponentPermission } from "@audit/domain/components/manifest"
import type { ComponentPermissionInfo } from "@audit/domain/components/schema"
import { ValidationError } from "@audit/domain/errors"
import { Effect } from "effect"
import { catalogText } from "../roles/queries.ts"

export const permissionInfo = (
  permissions: ReadonlyArray<ComponentPermission>,
): ReadonlyArray<ComponentPermissionInfo> =>
  permissions.map((permission) => ({
    permission,
    title: catalogText(`component.permission.${permission}.title`),
    description: catalogText(`component.permission.${permission}.description`),
  }))

export const enforcementText = () => catalogText("component.permissions.enforcement")

/** The package the owner inspected and the permissions they accepted for it, as sent. */
export interface Consent {
  readonly sha256: string
  readonly permissions: ReadonlyArray<string>
}

/**
 * Refuses a package other than the one the owner inspected, or one asking for a permission they
 * did not accept. For an update, `running` names the version that keeps running meanwhile.
 */
export const requireConsent = (
  consent: Consent,
  inspected: { readonly sha256: string; readonly permissions: ReadonlyArray<ComponentPermission> },
  running: string | null,
) =>
  Effect.gen(function* () {
    if (consent.sha256 !== inspected.sha256) {
      return yield* new ValidationError({
        message:
          "This is not the package you reviewed; inspect it again and accept what it asks for",
        field: "sha256",
      })
    }
    const missing = inspected.permissions.filter(
      (permission) => !consent.permissions.includes(permission),
    )
    if (missing.length > 0) {
      return yield* new ValidationError({
        message: `It asks for permissions you did not accept: ${missing.join(", ")}${
          running === null ? "" : `. Version ${running} keeps running until you accept them`
        }`,
        field: "permissions",
      })
    }
  })
