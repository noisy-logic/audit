/**
 * `audit-component.json`, checked. `@audit/component-sdk/manifest` types it for authors; this is the
 * server's reading of it, which refuses anything the types do not describe (an unknown key, a
 * `script-src` entry, a wildcard origin) rather than ignoring it.
 */
import { Schema } from "effect"
import { CoreEntityType } from "../entity.ts"
import { CoreNotificationKind } from "../notifications/schema.ts"
import { BEFORE_HOOKS, isSubscribableEvent, TRANSFORMERS } from "./hooks.ts"
import { isBounded, parseRange, parseVersion } from "./semver.ts"
import { settingValueProblem } from "./settings.ts"

/** Lowercase letters, digits and `-`, starting with a letter; at most 40 characters. */
export const ComponentId = Schema.String.check(
  Schema.makeFilter<string>((id) =>
    /^[a-z][a-z0-9-]{0,39}$/.test(id) && !id.endsWith("-")
      ? undefined
      : "must be lowercase letters, digits and -, start with a letter and be at most 40 characters",
  ),
)
export type ComponentId = typeof ComponentId.Type

/**
 * Ids of the built-in features, whose data their official component takes over once it moves
 * (`adoptBundledComponents`): the core migration moves their tables into that id's schema.
 */
const BUILT_IN_FEATURE_IDS: Readonly<Record<string, true>> = {
  assistant: true,
  calendar: true,
  graph: true,
}

/** Whether `id` is a built-in feature's: its official component adopts the feature's data. */
export const isBuiltInFeatureId = (id: string): boolean => Object.hasOwn(BUILT_IN_FEATURE_IDS, id)

/**
 * Ids of the official components, held whether or not an installation bundles their package.
 * The one list: add an official component here.
 */
const OFFICIAL_COMPONENT_IDS: Readonly<Record<string, true>> = {
  mail: true,
  github: true,
  "auth-better-auth": true,
  "auth-password-api": true,
  "auth-oidc": true,
}

/**
 * Whether only a package bundled with the server may take `id`: a built-in feature's or an
 * official component's. The ids of the packages in the bundled folder are held the same way, at
 * install.
 */
export const isReservedComponentId = (id: string): boolean =>
  isBuiltInFeatureId(id) || Object.hasOwn(OFFICIAL_COMPONENT_IDS, id)

/** The Postgres schema of a component's own tables: `component_<id with - as _>`. */
export const componentSchemaName = (id: ComponentId): string =>
  `component_${id.replaceAll("-", "_")}`

/**
 * A path inside the package: relative, `/`-separated, made of letters, digits, `.`, `_` and `-`,
 * with no `.` or `..` segment.
 */
export const isPackagePath = (path: string): boolean =>
  path.length > 0 &&
  path.length <= 200 &&
  path
    .split("/")
    .every((segment) => /^[A-Za-z0-9._-]+$/.test(segment) && segment !== "." && segment !== "..")

const PackagePath = Schema.String.check(
  Schema.makeFilter<string>((path) =>
    isPackagePath(path)
      ? undefined
      : "must be a relative path of letters, digits, '.', '_' and '-' without '..'",
  ),
)

const Text = (max: number) =>
  Schema.String.check(
    Schema.makeFilter<string>((text) =>
      text.trim().length > 0 && text.length <= max
        ? undefined
        : `must be non-empty and at most ${max} characters`,
    ),
  )

/** One text for every language, or one per locale with `en` as the fallback. */
export const LocalizedText = Schema.Union([
  Text(500),
  Schema.Record(Schema.String, Text(500)).check(
    Schema.makeFilter<Record<string, string>>((texts) =>
      typeof texts.en === "string" ? undefined : "needs an `en` text",
    ),
  ),
])
export type LocalizedText = typeof LocalizedText.Type

export const ComponentPermission = Schema.Literals([
  "members.read",
  "content.read",
  "content.write",
  // Every item's text as the system, private ones included (`host.items.text`, `ItemsIndexed`).
  "content.read_all",
  // Edits as the assistant on a person's behalf (`person.assistant()`).
  "assistant",
  "network",
  "secrets",
  "notifications",
  "media",
])
export type ComponentPermission = typeof ComponentPermission.Type

const PagePath = Schema.String.check(
  Schema.makeFilter<string>((path) =>
    /^\/[A-Za-z0-9:/._-]*$/.test(path) && path.length <= 200
      ? undefined
      : "must start with / and use letters, digits, ':', '.', '_' and '-'",
  ),
)

/**
 * A GET below the component's own API (`/calendars`, `/events/:id?full=1`): letters, digits and
 * the characters of a path and query; `:name` stands for the page's parameter of that name.
 */
const ReadPath = Schema.String.check(
  Schema.makeFilter<string>((path) =>
    /^\/[A-Za-z0-9:/._~%?=&-]*$/.test(path) && path.length <= 300
      ? undefined
      : "must start with / and use letters, digits and the characters of a path and query",
  ),
)

/** A name a component gives a thing of its own: lowercase letters, digits and `_`. */
const OwnName = Schema.String.check(
  Schema.makeFilter<string>((name) =>
    /^[a-z][a-z0-9_]{0,39}$/.test(name)
      ? undefined
      : "must be lowercase letters, digits and _, start with a letter and be at most 40 characters",
  ),
)

/** Like `OwnName`, optionally in two parts (`accounts.manage`), as permissions and events are. */
const DottedName = Schema.String.check(
  Schema.makeFilter<string>((name) =>
    /^[a-z][a-z0-9_]{0,39}(?:\.[a-z][a-z0-9_]{0,39})?$/.test(name)
      ? undefined
      : "must be lowercase letters, digits and _, optionally two parts joined by a dot",
  ),
)

/** A command or slash command id: letters, digits and `-`. */
const CommandId = Schema.String.check(
  Schema.makeFilter<string>((id) =>
    /^[a-z][a-z0-9-]{0,63}$/.test(id) ? undefined : "must be lowercase letters, digits and -",
  ),
)

/** Five cron fields, UTC. */
const Cron = Schema.String.check(
  Schema.makeFilter<string>((cron) =>
    /^([0-9*,/-]+)( [0-9*,/-]+){4}$/.test(cron)
      ? undefined
      : "must be a cron expression of five fields, such as 0 3 * * *",
  ),
)

/**
 * A service between components: `<component id>.<name>`, such as `calendar.events`. The provider
 * publishes it under its own id; others require it by that id and a version range.
 */
export const ServiceId = Schema.String.check(
  Schema.makeFilter<string>((id) =>
    /^[a-z][a-z0-9-]{0,39}\.[a-z][a-zA-Z0-9]{0,39}$/.test(id)
      ? undefined
      : "must be <component id>.<name>, such as calendar.events",
  ),
)

export const SettingType = Schema.Literals([
  "boolean",
  "string",
  "text",
  "number",
  "select",
  "multiselect",
  "url",
  "secret",
  "member",
  "project",
  "channel",
  "column",
])
export type SettingType = typeof SettingType.Type

export const SettingField = Schema.Struct({
  key: OwnName,
  label: LocalizedText,
  help: Schema.optionalKey(LocalizedText),
  type: SettingType,
  /** Never for a `secret`. */
  default: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Array(Schema.String)]),
  ),
  /** The choices of a `select` or `multiselect`. */
  options: Schema.optionalKey(
    Schema.Array(Schema.Struct({ value: Text(100), label: LocalizedText })).check(
      Schema.isMaxLength(50),
    ),
  ),
  required: Schema.optionalKey(Schema.Boolean),
})
export type SettingField = typeof SettingField.Type

/** A settings form the host renders, checks and stores; keys are unique. */
export const SettingsSchema = Schema.Array(SettingField)
  .check(Schema.isMaxLength(50))
  .check(
    Schema.makeFilter<ReadonlyArray<SettingField>>((fields) => {
      const keys = new Set<string>()
      for (const field of fields) {
        if (keys.has(field.key)) return `setting ${field.key} is declared twice`
        keys.add(field.key)
        if (field.type === "secret" && field.default !== undefined)
          return `secret setting ${field.key} cannot have a default`
        if (
          (field.type === "select" || field.type === "multiselect") &&
          (field.options?.length ?? 0) === 0
        )
          return `${field.type} setting ${field.key} needs options`
        const wrongDefault =
          field.default === undefined ? null : settingValueProblem(field, field.default)
        if (wrongDefault !== null) return `the default of ${wrongDefault}`
      }
      return undefined
    }),
  )
export type SettingsSchema = typeof SettingsSchema.Type

export const SettingsScope = Schema.Literals(["workspace", "user", "project"])
export type SettingsScope = typeof SettingsScope.Type

const WorkspaceRoleName = Schema.Literals(["owner", "admin", "member", "guest"])

/** A view a component adds somewhere with a title and an icon (a side view, a project view). */
const TitledView = Schema.Struct({ id: OwnName, title: LocalizedText, icon: Text(64) })

export const ComponentContributions = Schema.Struct({
  navigation: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        page: PagePath,
        label: LocalizedText,
        icon: Text(64),
        /** Its web module counts something beside it (`badges`). */
        badge: Schema.optionalKey(Schema.Boolean),
        /** The workspace's group it is listed in; `components` without one. */
        group: Schema.optionalKey(
          Schema.Literals(["primary", "workspace", "knowledge", "components"]),
        ),
        /** Listed right after this entry of its group (`docs`); at the group's end without one. */
        after: Schema.optionalKey(Text(64)),
      }),
    ).check(Schema.isMaxLength(20)),
  ),
  pages: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        path: PagePath,
        title: LocalizedText,
        /** `full`: the page fills the content area and draws its own header. */
        layout: Schema.optionalKey(Schema.Literals(["page", "full"])),
        /** What the page reads first, started with its code instead of after it. */
        reads: Schema.optionalKey(Schema.Array(ReadPath).check(Schema.isMaxLength(8))),
      }),
    ).check(Schema.isMaxLength(100)),
  ),
  /** Forms the host renders and stores, per scope. */
  settings: Schema.optionalKey(
    Schema.Struct({
      workspace: Schema.optionalKey(SettingsSchema),
      user: Schema.optionalKey(SettingsSchema),
      project: Schema.optionalKey(SettingsSchema),
      /** One line under the title of its settings pages: what they change. */
      description: Schema.optionalKey(LocalizedText),
      /** Scopes where its web module draws a panel of its own under the form. */
      panels: Schema.optionalKey(Schema.Array(SettingsScope).check(Schema.isMaxLength(3))),
    }),
  ),
  /** Keys that run one of its commands: `g m` (one after another) or `Mod+Shift+M`. */
  shortcuts: Schema.optionalKey(
    Schema.Array(Schema.Struct({ command: CommandId, keys: Text(32) })).check(
      Schema.isMaxLength(20),
    ),
  ),
  /** Entries it adds to the menu of items of these kinds (`task`, `doc`, its own types). */
  menus: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: OwnName,
        on: Schema.Array(Text(64)).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
        title: LocalizedText,
      }),
    ).check(Schema.isMaxLength(20)),
  ),
  /** Sections on the side of a task's or a doc's page, or on the person's home page. */
  sections: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: OwnName,
        on: Schema.Literals(["task", "doc", "home"]),
        title: LocalizedText,
      }),
    ).check(Schema.isMaxLength(10)),
  ),
  /** Signs on tasks' cards: its web module answers them for the cards in view (`taskMarks`). */
  taskMarks: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: OwnName })).check(Schema.isMaxLength(5)),
  ),
  /** Views of the docs workspace's side pane. */
  sideViews: Schema.optionalKey(Schema.Array(TitledView).check(Schema.isMaxLength(5))),
  /** Views it adds to every project, under `/p/<project>/<id>`. */
  projectViews: Schema.optionalKey(Schema.Array(TitledView).check(Schema.isMaxLength(5))),
  /** Panels of the whole app, opened from the top bar; one shows at a time. */
  panels: Schema.optionalKey(Schema.Array(TitledView).check(Schema.isMaxLength(2))),
  /** Actions on text, fields and items, offered where `on` says. */
  actions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: OwnName,
        title: LocalizedText,
        on: Schema.Array(
          Schema.Literals([
            "selection",
            "text",
            "composer",
            "column",
            "channel",
            "task",
            "doc",
            "calendar",
            "event",
          ]),
        ).check(Schema.isMinLength(1), Schema.isMaxLength(9)),
        icon: Schema.optionalKey(Text(64)),
      }),
    ).check(Schema.isMaxLength(30)),
  ),
  /** Command palette entries; the web module runs them. */
  commands: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: CommandId,
        title: LocalizedText,
        keywords: Schema.optionalKey(Schema.Array(Text(64))),
      }),
    ).check(Schema.isMaxLength(50)),
  ),
  slashCommands: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Text(64),
        title: LocalizedText,
        keywords: Schema.optionalKey(Schema.Array(Text(64))),
      }),
    ).check(Schema.isMaxLength(50)),
  ),
  docBlocks: Schema.optionalKey(
    Schema.Array(Schema.Struct({ type: Text(64), title: LocalizedText })).check(
      Schema.isMaxLength(50),
    ),
  ),
  /** Title of its group in search results; its server module provides the results. */
  search: Schema.optionalKey(Schema.Struct({ title: LocalizedText })),
  /** It ranks core's search hits too (`host.search.rank`); core fuses the rankings. */
  ranker: Schema.optionalKey(Schema.Boolean),
  /**
   * Item types stored as core entities `<component id>:<name>`; with `bare`, as `<name>` alone
   * (a bundled component keeping the name a built-in feature gave its items).
   */
  itemTypes: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: OwnName,
        title: LocalizedText,
        /** A Lucide icon name. */
        icon: Text(64),
        container: Schema.optionalKey(Schema.Boolean),
        linkable: Schema.optionalKey(Schema.Boolean),
        searchable: Schema.optionalKey(Schema.Boolean),
        bare: Schema.optionalKey(Schema.Boolean),
        /** The page an item of this type opens on, with `:id` (`/notes/:id`). */
        page: Schema.optionalKey(PagePath),
        /** Its web module draws an item of this type inside docs (`embeds`). */
        embed: Schema.optionalKey(Schema.Boolean),
      }),
    ).check(Schema.isMaxLength(20)),
  ),
  /**
   * Notification kinds `<component id>:<kind>` (with `bare`, `<kind>` alone, as `itemTypes`),
   * each with its own switch for every person.
   */
  notifications: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        kind: OwnName,
        title: LocalizedText,
        bare: Schema.optionalKey(Schema.Boolean),
      }),
    ).check(Schema.isMaxLength(30)),
  ),
  /** Permissions `<component id>:<name>`. */
  permissions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: DottedName,
        scope: Schema.Literals(["workspace", "project"]),
        grantable: Schema.Boolean,
        defaultRoles: Schema.Array(WorkspaceRoleName),
        title: LocalizedText,
        description: Schema.optionalKey(LocalizedText),
      }),
    ).check(Schema.isMaxLength(50)),
  ),
  /** Roles `<component id>:<name>` over its own permissions only. */
  roles: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: OwnName,
        title: LocalizedText,
        description: Schema.optionalKey(LocalizedText),
        permissions: Schema.Array(DottedName),
      }),
    ).check(Schema.isMaxLength(20)),
  ),
  /** Outside things it recognises by URL (URLPattern syntax), resolves and searches. */
  links: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: OwnName,
        title: LocalizedText,
        patterns: Schema.Array(Text(300)).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
        /** Its web module draws a link it recognises as a card (`linkCards`). */
        card: Schema.optionalKey(Schema.Boolean),
      }),
    ).check(Schema.isMaxLength(10)),
  ),
  /** Before-hooks it registers, from the closed catalogue. */
  hooks: Schema.optionalKey(Schema.Array(Schema.Literals(BEFORE_HOOKS))),
  transformers: Schema.optionalKey(Schema.Array(Schema.Literals(TRANSFORMERS))),
  events: Schema.optionalKey(
    Schema.Struct({
      /** Domain events or other components' events it handles; `durable` ones are never lost. */
      subscribe: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            type: Schema.String.check(
              Schema.makeFilter<string>((type) =>
                isSubscribableEvent(type)
                  ? undefined
                  : `${type} is not an event a component may subscribe to`,
              ),
            ),
            durable: Schema.optionalKey(Schema.Boolean),
          }),
        ).check(Schema.isMaxLength(50)),
      ),
      /** Its own events, published as `<component id>:<name>`. */
      emit: Schema.optionalKey(Schema.Array(DottedName).check(Schema.isMaxLength(50))),
    }),
  ),
  /** Background jobs it handles, some on a schedule (UTC cron). */
  jobs: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Text(64), schedule: Schema.optionalKey(Cron) })).check(
      Schema.isMaxLength(50),
    ),
  ),
  /** Operator commands: `audit component <id> <name> [args…]`. */
  cli: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: CommandId, description: Text(200) })).check(
      Schema.isMaxLength(20),
    ),
  ),
  /** It adds demo data when the workspace is seeded with demo content. */
  seed: Schema.optionalKey(Schema.Boolean),
  /**
   * It is a sign-in provider (`host.auth.provider`), registered under the component's id. Only a
   * `boot` component may be one.
   */
  signIn: Schema.optionalKey(Schema.Boolean),
  /**
   * Public paths outside `/hooks/<id>` that stay stable (an old feed address), served by its hook
   * of the same path.
   */
  aliases: Schema.optionalKey(
    Schema.Array(Schema.Struct({ path: PagePath })).check(Schema.isMaxLength(5)),
  ),
  /**
   * Its tables that hold a person's data, by the column naming them: the host deletes their rows
   * when the person is deleted and includes them in their export, also while it is disabled.
   */
  personalData: Schema.optionalKey(
    Schema.Array(Schema.Struct({ table: OwnName, column: OwnName })).check(Schema.isMaxLength(30)),
  ),
  /**
   * Its tables whose rows let a person in without a session (a calendar feed's token), by the
   * column naming them: the host deletes those rows in the transaction that revokes the person's
   * credentials or deactivates them (signing out everywhere, a link taken back), also while the
   * component is stopped, disabled or uninstalled.
   */
  sessionlessAccess: Schema.optionalKey(
    Schema.Array(Schema.Struct({ table: OwnName, column: OwnName })).check(Schema.isMaxLength(10)),
  ),
  /**
   * Its tables' columns that name another of its items besides the item's parent (an edited
   * occurrence's series): retention purges such items together, or keeps them all while one is
   * live, also while it is disabled.
   */
  itemLinks: Schema.optionalKey(
    Schema.Array(Schema.Struct({ table: OwnName, parent: OwnName, child: OwnName })).check(
      Schema.isMaxLength(20),
    ),
  ),
})
export type ComponentContributions = typeof ComponentContributions.Type

/**
 * A CSP source a component may add: an `https:` or `wss:` origin, with an optional port and at
 * most a `*.` wildcard under a registrable name (`https://*.example.com`). A bare scheme, a
 * wildcard for every host, keywords, `data:`, `blob:` and paths are refused.
 */
export const isComponentCspSource = (source: string): boolean => {
  const match = /^(https|wss):\/\/(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*)(:\d{1,5})?$/.exec(source)
  if (match === null) return false
  const labels = match[3]!.split(".")
  if (labels.some((label) => label.length === 0 || label.startsWith("-") || label.endsWith("-")))
    return false
  // `https://*.com` would allow a whole top-level domain.
  return match[2] === undefined || labels.length >= 2
}

const CspSource = Schema.String.check(
  Schema.makeFilter<string>((source) =>
    isComponentCspSource(source)
      ? undefined
      : `"${source}" must be an https: or wss: origin without a wildcard for every host`,
  ),
)

const CspSources = Schema.optionalKey(Schema.Array(CspSource).check(Schema.isMaxLength(20)))

export const ComponentCsp = Schema.Struct({
  "connect-src": CspSources,
  "img-src": CspSources,
  "media-src": CspSources,
  "frame-src": CspSources,
})
export type ComponentCsp = typeof ComponentCsp.Type

export const ComponentPermissionsPolicy = Schema.Literals([
  "camera",
  "microphone",
  "display-capture",
])
export type ComponentPermissionsPolicy = typeof ComponentPermissionsPolicy.Type

const SemanticVersion = Schema.String.check(
  Schema.makeFilter<string>((version) =>
    parseVersion(version) !== null ? undefined : "must be a semantic version such as 1.2.0",
  ),
)

const VersionRange = Schema.String.check(
  Schema.makeFilter<string>((range) =>
    parseRange(range) !== null ? undefined : "must be a semver range such as >=3.0.0 <4",
  ),
)

/** A range a newer major can never satisfy by accident: every alternative has an upper bound. */
const BoundedRange = VersionRange.check(
  Schema.makeFilter<string>((range) =>
    isBounded(parseRange(range)!)
      ? undefined
      : "needs an upper bound, such as >=3.0.0 <4, so a later major is not assumed to fit",
  ),
)

const Services = Schema.Record(ServiceId, VersionRange).check(
  Schema.makeFilter<Record<string, string>>((services) =>
    Object.keys(services).length <= 20 ? undefined : "at most 20 services",
  ),
)

/** The first path segments the app serves itself; an alias may not take one. */
const RESERVED_SEGMENTS: Record<string, true> = {
  api: true,
  hooks: true,
  x: true,
  components: true,
  assets: true,
  rpc: true,
  collab: true,
  readyz: true,
  healthz: true,
  files: true,
  openapi: true,
  "sw.js": true,
}

const ManifestFields = Schema.Struct({
  manifestVersion: Schema.Literal(2),
  id: ComponentId,
  name: Text(80),
  version: SemanticVersion,
  description: LocalizedText,
  author: Schema.optionalKey(Text(200)),
  homepage: Schema.optionalKey(Text(500)),
  license: Schema.optionalKey(Text(100)),
  /** A Lucide icon name. */
  icon: Schema.optionalKey(Text(64)),
  /** Semver range of audit versions it runs on, with an upper bound: `>=3.0.0 <4`. */
  engines: Schema.Struct({ audit: BoundedRange }),
  /**
   * `boot`: loads before the server listens (auth providers), only from the bundled folder.
   * `ready` (default): starts once the server listens.
   */
  phase: Schema.optionalKey(Schema.Literals(["boot", "ready"])),
  server: Schema.optionalKey(PackagePath),
  web: Schema.optionalKey(PackagePath),
  style: Schema.optionalKey(PackagePath),
  migrations: Schema.optionalKey(PackagePath),
  permissions: Schema.Array(ComponentPermission),
  /** Services of other components it cannot run without: it is `blocked` while one is missing. */
  requires: Schema.optionalKey(Services),
  /** Services it uses when they are there. */
  optional: Schema.optionalKey(Services),
  /**
   * Extension points of other components it implements, by id and the range of the owner's
   * version it was written for: `{ "assistant.tools": "^1.0.0" }`. Many components may implement
   * one; the owner lists the running ones (`host.services.implementations`).
   */
  implements: Schema.optionalKey(Services),
  /** Services it offers others, by id and its version. */
  provides: Schema.optionalKey(
    Schema.Record(ServiceId, SemanticVersion).check(
      Schema.makeFilter<Record<string, string>>((services) =>
        Object.keys(services).length <= 20 ? undefined : "at most 20 services",
      ),
    ),
  ),
  contributes: Schema.optionalKey(ComponentContributions),
  csp: Schema.optionalKey(ComponentCsp),
  permissionsPolicy: Schema.optionalKey(Schema.Array(ComponentPermissionsPolicy)),
})

const duplicate = (values: ReadonlyArray<string>): string | undefined =>
  values.find((value, index) => values.indexOf(value) !== index)

/** What the fields cannot say alone: references between them and their own ids. */
const manifestProblem = (manifest: typeof ManifestFields.Type): string | undefined => {
  const contributes = manifest.contributes ?? {}
  const pages = new Set(contributes.pages?.map((page) => page.path))
  const missing = contributes.navigation?.find((entry) => !pages.has(entry.page))
  if (missing !== undefined)
    return `navigation opens ${missing.page}, which is not among contributes.pages`
  const itemPage = contributes.itemTypes?.find(
    (type) => type.page !== undefined && !pages.has(type.page),
  )
  if (itemPage !== undefined)
    return `item type ${itemPage.name} opens on ${itemPage.page}, which is not among contributes.pages`
  const commands = new Set(contributes.commands?.map((command) => command.id))
  const shortcut = contributes.shortcuts?.find((entry) => !commands.has(entry.command))
  if (shortcut !== undefined)
    return `shortcut ${shortcut.keys} runs ${shortcut.command}, which is not among contributes.commands`
  if (contributes.settings?.panels !== undefined && manifest.web === undefined)
    return "settings panels are drawn by a web module: set web"
  for (const service of Object.keys(manifest.provides ?? {})) {
    if (!service.startsWith(`${manifest.id}.`))
      return `provides ${service}, which is not under its own id (${manifest.id}.…)`
  }
  for (const service of [
    ...Object.keys(manifest.requires ?? {}),
    ...Object.keys(manifest.optional ?? {}),
  ]) {
    if (service.startsWith(`${manifest.id}.`)) return `requires its own service ${service}`
  }
  for (const service of Object.keys(manifest.implements ?? {})) {
    if (service.startsWith(`${manifest.id}.`)) return `implements its own service ${service}`
  }
  const lists: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["itemTypes", contributes.itemTypes?.map((type) => type.name) ?? []],
    ["notifications", contributes.notifications?.map((kind) => kind.kind) ?? []],
    ["permissions", contributes.permissions?.map((permission) => permission.name) ?? []],
    ["roles", contributes.roles?.map((role) => role.name) ?? []],
    ["links", contributes.links?.map((link) => link.id) ?? []],
    ["hooks", contributes.hooks ?? []],
    ["transformers", contributes.transformers ?? []],
    ["jobs", contributes.jobs?.map((job) => job.name) ?? []],
    ["cli", contributes.cli?.map((command) => command.name) ?? []],
    ["commands", contributes.commands?.map((command) => command.id) ?? []],
    ["slashCommands", contributes.slashCommands?.map((command) => command.id) ?? []],
    ["docBlocks", contributes.docBlocks?.map((block) => block.type) ?? []],
    ["pages", contributes.pages?.map((page) => page.path) ?? []],
    ["menus", contributes.menus?.map((menu) => menu.id) ?? []],
    ["sections", contributes.sections?.map((section) => section.id) ?? []],
    ["taskMarks", contributes.taskMarks?.map((mark) => mark.id) ?? []],
    ["sideViews", contributes.sideViews?.map((view) => view.id) ?? []],
    ["projectViews", contributes.projectViews?.map((view) => view.id) ?? []],
    ["panels", contributes.panels?.map((panel) => panel.id) ?? []],
    ["actions", contributes.actions?.map((action) => action.id) ?? []],
    ["shortcuts", contributes.shortcuts?.map((entry) => entry.keys) ?? []],
    ["events.subscribe", contributes.events?.subscribe?.map((event) => event.type) ?? []],
    ["events.emit", contributes.events?.emit ?? []],
    ["aliases", contributes.aliases?.map((alias) => alias.path) ?? []],
  ]
  for (const [list, values] of lists) {
    const twice = duplicate(values)
    if (twice !== undefined) return `contributes.${list} names ${twice} twice`
  }
  const permissions = new Set(contributes.permissions?.map((permission) => permission.name))
  for (const role of contributes.roles ?? []) {
    const foreign = role.permissions.find((permission) => !permissions.has(permission))
    if (foreign !== undefined)
      return `role ${role.name} holds ${foreign}, which is not among its contributes.permissions`
  }
  for (const permission of contributes.permissions ?? []) {
    if (!permission.defaultRoles.includes("owner"))
      return `permission ${permission.name} must list owner among its default roles`
  }
  for (const alias of contributes.aliases ?? []) {
    const first = alias.path.split("/")[1] ?? ""
    if (first.length === 0 || first.startsWith(":") || RESERVED_SEGMENTS[first] === true)
      return `alias ${alias.path} must start with a fixed segment the app does not serve itself`
  }
  if (
    contributes.events?.subscribe?.some((event) => event.type === "ItemsIndexed") === true &&
    !manifest.permissions.includes("content.read_all")
  )
    return "subscribing to ItemsIndexed needs the content.read_all permission"
  if (manifest.phase === "boot" && manifest.server === undefined)
    return "a boot component needs a server module"
  if (contributes.signIn === true && manifest.phase !== "boot")
    return 'a sign-in provider (contributes.signIn) loads before sign-in: set "phase": "boot"'
  const coreType = contributes.itemTypes?.find(
    (type) => type.bare === true && Schema.is(CoreEntityType)(type.name),
  )
  if (coreType !== undefined) return `item type ${coreType.name} is one of core's own`
  const coreKind = contributes.notifications?.find(
    (kind) => kind.bare === true && Schema.is(CoreNotificationKind)(kind.kind),
  )
  if (coreKind !== undefined) return `notification kind ${coreKind.kind} is one of core's own`
  return undefined
}

/**
 * Whether it keeps bare names (`itemTypes[].bare`, `notifications[].bare`): only a package from
 * the bundled components folder may, as only it may take over a built-in feature's items.
 */
export const keepsBareNames = (manifest: ComponentManifest): boolean =>
  (manifest.contributes?.itemTypes ?? []).some((type) => type.bare === true) ||
  (manifest.contributes?.notifications ?? []).some((kind) => kind.bare === true)

/** The entity type an item type of the component is stored as: `<id>:<name>`, or `<name>`. */
export const storedItemType = (manifest: ComponentManifest, name: string): string =>
  manifest.contributes?.itemTypes?.some((type) => type.name === name && type.bare === true) === true
    ? name
    : `${manifest.id}:${name}`

/** The notification kind a kind of the component is stored as, as `storedItemType`. */
export const storedNotificationKind = (manifest: ComponentManifest, kind: string): string =>
  manifest.contributes?.notifications?.some(
    (declared) => declared.kind === kind && declared.bare === true,
  ) === true
    ? kind
    : `${manifest.id}:${kind}`

/** `audit-component.json`, version 2. */
export const ComponentManifest = ManifestFields.check(
  Schema.makeFilter<typeof ManifestFields.Type>(manifestProblem),
)
export type ComponentManifest = typeof ComponentManifest.Type

/** The manifest's file name, at the root of every package. */
export const MANIFEST_FILE = "audit-component.json"

/** Why a manifest of an older format is refused before its fields are read, or `null`. */
export const manifestVersionProblem = (json: unknown): string | null => {
  const version =
    typeof json === "object" && json !== null && "manifestVersion" in json
      ? json.manifestVersion
      : undefined
  if (version === 2) return null
  return version === 1
    ? "manifestVersion 1 is no longer supported; move the component to manifestVersion 2 (see docs/components)"
    : "manifestVersion must be 2"
}
