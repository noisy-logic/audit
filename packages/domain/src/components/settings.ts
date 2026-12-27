/**
 * The values of a component's settings forms, checked by their fields' types. Who may read or
 * change a form depends on its scope: the workspace's needs the workspace settings right (an auth
 * provider's, the owner), a project's needs its settings right, a person's is their own.
 */
import { Schema } from "effect"
import { secretValueProblem } from "./host-rules.ts"
import type { SettingField } from "./manifest.ts"

export const MAX_SETTING_STRING = 1_000
export const MAX_SETTING_TEXT = 20_000

/**
 * Why `value` does not fit `field`, or `null`. References (`member`, `project`, `channel`,
 * `column`) are checked here as ids only; the host checks that they name something the person may
 * see, and a `column` one of the project's boards.
 */
export const settingValueProblem = (field: SettingField, value: unknown): string | null => {
  switch (field.type) {
    case "boolean":
      return typeof value === "boolean" ? null : `${field.key} is true or false`
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : `${field.key} is a number`
    case "string":
      return typeof value === "string" && value.length <= MAX_SETTING_STRING
        ? null
        : `${field.key} is a text of at most ${MAX_SETTING_STRING} characters`
    case "text":
      return typeof value === "string" && value.length <= MAX_SETTING_TEXT
        ? null
        : `${field.key} is a text of at most ${MAX_SETTING_TEXT} characters`
    case "url": {
      if (typeof value !== "string" || value.length > 2_000) return `${field.key} is a web address`
      try {
        const url = new URL(value)
        return url.protocol === "https:" || url.protocol === "http:"
          ? null
          : `${field.key} is an http or https address`
      } catch {
        return `${field.key} is a web address`
      }
    }
    case "select":
      return typeof value === "string" && (field.options ?? []).some((o) => o.value === value)
        ? null
        : `${field.key} is one of its options`
    case "multiselect":
      return Array.isArray(value) &&
        new Set(value).size === value.length &&
        value.every(
          (item) => typeof item === "string" && (field.options ?? []).some((o) => o.value === item),
        )
        ? null
        : `${field.key} is a list of its options`
    case "secret":
      return typeof value === "string" && value.length > 0
        ? secretValueProblem(value)
        : `${field.key} is a non-empty text`
    case "member":
    case "project":
    case "channel":
    case "column":
      return typeof value === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
        ? null
        : `${field.key} is an id`
  }
}

/** A form as a browser gets it: the fields, the values, and only whether each secret is set. */
export const ComponentSettingsView = Schema.Struct({
  componentId: Schema.String,
  scope: Schema.Literals(["workspace", "user", "project"]),
  /** As the manifest declares them. */
  fields: Schema.Array(Schema.Unknown),
  /** Stored values and defaults; never a secret's. */
  values: Schema.Record(Schema.String, Schema.Unknown),
  /** For each secret field, whether a value is set. */
  secrets: Schema.Record(Schema.String, Schema.Boolean),
})
export type ComponentSettingsView = typeof ComponentSettingsView.Type

/** Changes to a form: a value per key, `null` to clear it (back to its default). */
export const UpdateComponentSettings = Schema.Struct({
  values: Schema.Record(Schema.String, Schema.Unknown),
})
export type UpdateComponentSettings = typeof UpdateComponentSettings.Type
