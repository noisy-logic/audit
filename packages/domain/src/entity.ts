import { Schema } from "effect"

/** The core's entity types, seeded in the `entity_types` registry. */
export const CoreEntityType = Schema.Literals([
  "user",
  "team",
  "project",
  "board",
  "task",
  "doc",
  "comment",
  "channel",
  "message",
  "calendar",
  "event",
  "file",
  "space",
  "folder",
])
export type CoreEntityType = typeof CoreEntityType.Type

/**
 * The shape of a component's type name: `<component id>:<type>`. The type part is lowercase
 * letters, digits and `_`, starting with a letter, so an action on it (`mail:thread.read`) still
 * splits at its last dot.
 */
export const COMPONENT_ENTITY_TYPE = /^[a-z][a-z0-9-]{0,39}:[a-z][a-z0-9_]{0,39}$/

/** An entity type a component registered: `<component id>:<type>`, such as `mail:thread`. */
export const ComponentEntityType = Schema.TemplateLiteral([
  Schema.String,
  ":",
  Schema.String,
]).check(Schema.isPattern(COMPONENT_ENTITY_TYPE))
export type ComponentEntityType = typeof ComponentEntityType.Type

/**
 * Everything that has a row in `entities` and can be referenced, searched and audited: a core type
 * or a component's. Whether it is a container, linkable or searchable is the registry's answer
 * (`entity_types`), never a list in code.
 */
export const EntityType = Schema.Union([CoreEntityType, ComponentEntityType])
export type EntityType = typeof EntityType.Type

/** `mail` and `thread` → `mail:thread`. */
export const componentEntityType = (componentId: string, name: string): ComponentEntityType =>
  `${componentId}:${name}`

export const ReferenceKind = Schema.Literals([
  "mention",
  "link",
  "embed",
  "blocks",
  "relates",
  "duplicates",
  "scheduled_for",
  /** `[[Title]]`, `[[Title#Heading]]` or `[[Title#^id]]` in a doc; unresolved ones name a title. */
  "wikilink",
  "tag",
  /**
   * Something outside the workspace (a GitHub issue), named by its provider's canonical key; only
   * the key and the URL its author wrote are stored.
   */
  "external",
])
export type ReferenceKind = typeof ReferenceKind.Type
