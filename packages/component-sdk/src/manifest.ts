/**
 * `audit-component.json` version 2, at the root of every component package. It is plain data: the
 * owner sees what a component will do before installing it, the app lists its navigation, pages,
 * settings and item types without running its code, and the host refuses code that registers
 * anything else (see `@audit/domain/components/contributions`).
 */
import type { BeforeHookName, SubscribableEvent, TransformerName } from "./server.ts"

/** One text for every language, or one per locale (`en` is the fallback). */
export type LocalizedText = string | ({ readonly en: string } & Readonly<Record<string, string>>)

/**
 * What a component asks for, explained to the owner, who accepts it before the package runs.
 * Checked by the host API, not a sandbox: `content.read_all`, `assistant` and `network` guard host
 * calls; the others describe. The component runs with the server's full rights.
 */
export type ComponentPermission =
  /** Reads names, emails and roles of members. */
  | "members.read"
  /** Reads projects, tasks, docs, chats or events. */
  | "content.read"
  /** Creates or changes projects, tasks, docs, chats or events. */
  | "content.write"
  /**
   * Reads the text of every item as the system, private ones included (`host.items.text`), and
   * hears when items are indexed (`ItemsIndexed`). It answers each person from what they may read.
   */
  | "content.read_all"
  /** Edits as the assistant on a person's behalf (`person.assistant()`), shown as the AI's. */
  | "assistant"
  /** Contacts other servers (`host.net.fetch`). */
  | "network"
  /** Keeps passwords or tokens, encrypted. */
  | "secrets"
  | "notifications"
  /** Uses the camera, microphone or screen in the browser. */
  | "media"

export interface ComponentNavigation {
  /** A page path from `contributes.pages`. */
  readonly page: string
  readonly label: LocalizedText
  /** A Lucide icon name, such as `mail`. */
  readonly icon: string
  /** Its web module counts something beside it (`badges` in `@audit/component-sdk/web`). */
  readonly badge?: boolean
  /** The workspace's group it is listed in; `components` without one. */
  readonly group?: "primary" | "workspace" | "knowledge" | "components"
  /**
   * Listed right after this entry of its group: `home`, `inbox`, `my-tasks`, `chat`, `docs`,
   * `projects`, `tags`; at the group's end without one, or when that entry is not there.
   */
  readonly after?: string
}

export interface ComponentPage {
  /** Path below `/x/<id>`, such as `/` or `/message/:messageId`. */
  readonly path: string
  readonly title: LocalizedText
  /**
   * `page` (the default): the app draws the title above the page. `full`: the page fills the
   * content area, its height too, and draws its own header (the kit's `PageHeader`).
   */
  readonly layout?: "page" | "full"
  /**
   * The GETs below the component's API the page makes first (`/calendars`, `/events/:id`, `:id`
   * being the page's parameter), 8 at most: the app starts them with the page's code, so they
   * are on their way before the page asks. Each must be exactly what the page then requests.
   */
  readonly reads?: ReadonlyArray<string>
}

export interface ComponentCommand {
  readonly id: string
  readonly title: LocalizedText
  readonly keywords?: ReadonlyArray<string>
}

/**
 * A block in docs. It is stored as a fenced code block whose language is `<component id>.<type>`, so
 * Markdown exports, Obsidian and an app without the component still show its source.
 */
export interface ComponentDocBlock {
  readonly type: string
  readonly title: LocalizedText
}

export type SettingType =
  | "boolean"
  | "string"
  | "text"
  | "number"
  | "select"
  | "multiselect"
  | "url"
  /** Stored sealed and never sent back to a browser. */
  | "secret"
  | "member"
  | "project"
  | "channel"
  /** A column of one of the project's boards; project settings only. */
  | "column"

export interface SettingField {
  readonly key: string
  readonly label: LocalizedText
  readonly help?: LocalizedText
  readonly type: SettingType
  /** Never for a `secret`; a list of option values for a `multiselect`. */
  readonly default?: string | number | boolean | ReadonlyArray<string>
  readonly options?: ReadonlyArray<{ readonly value: string; readonly label: LocalizedText }>
  readonly required?: boolean
}

export interface ComponentItemType {
  /** Stored as `<component id>:<name>`. */
  readonly name: string
  readonly title: LocalizedText
  readonly icon: string
  /** Grants on it flow down to the items under it. */
  readonly container?: boolean
  /** Can be the target of links. */
  readonly linkable?: boolean
  /** Its `index` text is found by search. */
  readonly searchable?: boolean
  /** The page an item of this type opens on, with `:id` (`/notes/:id`); among `pages`. */
  readonly page?: string
  /** Its web module draws an item of this type inside docs (`embeds`). */
  readonly embed?: boolean
}

/** A view with a title and an icon: a side view of the docs workspace, a project view. */
export interface ComponentView {
  readonly id: string
  readonly title: LocalizedText
  /** A Lucide icon name. */
  readonly icon: string
}

export interface ComponentPermissionDeclaration {
  /** Stored as `<component id>:<name>`; optionally two parts (`accounts.manage`). */
  readonly name: string
  /** `project`: can be given on one project. */
  readonly scope: "workspace" | "project"
  /** Whether roles may contain it. */
  readonly grantable: boolean
  /** Built-in roles that hold it; always includes `owner`. */
  readonly defaultRoles: ReadonlyArray<ComponentUserRoleName>
  readonly title: LocalizedText
  readonly description?: LocalizedText
}

export type ComponentUserRoleName = "owner" | "admin" | "member" | "guest"

export interface ComponentContributions {
  readonly navigation?: ReadonlyArray<ComponentNavigation>
  readonly pages?: ReadonlyArray<ComponentPage>
  readonly settings?: {
    readonly workspace?: ReadonlyArray<SettingField>
    readonly user?: ReadonlyArray<SettingField>
    readonly project?: ReadonlyArray<SettingField>
    /** One line under the title of its settings pages: what they change. */
    readonly description?: LocalizedText
    /** Scopes where its web module draws a panel of its own under the form (`settings`). */
    readonly panels?: ReadonlyArray<"workspace" | "user" | "project">
  }
  readonly commands?: ReadonlyArray<ComponentCommand>
  /** Keys that run one of its `commands`: `g m` (one after another) or `Mod+Shift+M`. */
  readonly shortcuts?: ReadonlyArray<{ readonly command: string; readonly keys: string }>
  /** Entries in the menu of items of the kinds in `on` (`task`, `doc`, its own types). */
  readonly menus?: ReadonlyArray<{
    readonly id: string
    readonly on: ReadonlyArray<string>
    readonly title: LocalizedText
  }>
  /** Sections on the side of a task's or a doc's page, or on home (`sections`). */
  readonly sections?: ReadonlyArray<{
    readonly id: string
    readonly on: "task" | "doc" | "home"
    readonly title: LocalizedText
  }>
  /** Signs it puts on tasks' cards in the board, My tasks and the task list (`taskMarks`). */
  readonly taskMarks?: ReadonlyArray<{ readonly id: string }>
  /** Views of the docs workspace's side pane (`sideViews`). */
  readonly sideViews?: ReadonlyArray<ComponentView>
  /** Views it adds to every project, under `/p/<project>/<id>` (`projectViews`). */
  readonly projectViews?: ReadonlyArray<ComponentView>
  /** Panels of the whole app, opened from the top bar (`panels`). */
  readonly panels?: ReadonlyArray<ComponentView>
  /** Actions on text, fields and items, by where they are offered (`actions`). */
  readonly actions?: ReadonlyArray<{
    readonly id: string
    readonly title: LocalizedText
    readonly on: ReadonlyArray<
      | "selection"
      | "text"
      | "composer"
      | "column"
      | "channel"
      | "task"
      | "doc"
      | "calendar"
      | "event"
    >
    /** A Lucide icon name. */
    readonly icon?: string
  }>
  readonly slashCommands?: ReadonlyArray<ComponentCommand>
  readonly docBlocks?: ReadonlyArray<ComponentDocBlock>
  /** Title of its group in search results; its server module provides the results. */
  readonly search?: { readonly title: LocalizedText }
  /** It ranks core's search hits (`host.search.rank`). */
  readonly ranker?: boolean
  readonly itemTypes?: ReadonlyArray<ComponentItemType>
  readonly notifications?: ReadonlyArray<{ readonly kind: string; readonly title: LocalizedText }>
  readonly permissions?: ReadonlyArray<ComponentPermissionDeclaration>
  /** Roles over its own permissions only. */
  readonly roles?: ReadonlyArray<{
    readonly name: string
    readonly title: LocalizedText
    readonly description?: LocalizedText
    readonly permissions: ReadonlyArray<string>
  }>
  /** Outside things it recognises by URL (URLPattern syntax). */
  readonly links?: ReadonlyArray<{
    readonly id: string
    readonly title: LocalizedText
    readonly patterns: ReadonlyArray<string>
    /** Its web module draws a link it recognises as a card (`linkCards`). */
    readonly card?: boolean
  }>
  readonly hooks?: ReadonlyArray<BeforeHookName>
  readonly transformers?: ReadonlyArray<TransformerName>
  readonly events?: {
    readonly subscribe?: ReadonlyArray<{
      readonly type: SubscribableEvent | `${string}:${string}`
      readonly durable?: boolean
    }>
    /** Its own events, published as `<component id>:<name>`. */
    readonly emit?: ReadonlyArray<string>
  }
  readonly jobs?: ReadonlyArray<{ readonly name: string; readonly schedule?: string }>
  /** `audit component <id> <name> [args…]`. */
  readonly cli?: ReadonlyArray<{ readonly name: string; readonly description: string }>
  readonly seed?: boolean
  /** It is a sign-in provider (`host.auth.provider`); needs `"phase": "boot"`. */
  readonly signIn?: boolean
  /** Stable public paths outside `/hooks/<id>`, served by its hook of the same path. */
  readonly aliases?: ReadonlyArray<{ readonly path: string }>
  /** Its tables holding a person's data, by the column naming them (deletion and export). */
  readonly personalData?: ReadonlyArray<{ readonly table: string; readonly column: string }>
  /**
   * Its tables whose rows let a person in without a session (a feed token), by the column naming
   * them: the host deletes those rows in the transaction that revokes the person's credentials or
   * deactivates them, whatever the component's state.
   */
  readonly sessionlessAccess?: ReadonlyArray<{ readonly table: string; readonly column: string }>
  /** Columns naming another of its items besides the parent: purged together by retention. */
  readonly itemLinks?: ReadonlyArray<{
    readonly table: string
    readonly parent: string
    readonly child: string
  }>
}

/** Additions to the Content-Security-Policy while the component is enabled. */
export type ComponentCsp = Partial<
  Record<"connect-src" | "img-src" | "media-src" | "frame-src", ReadonlyArray<string>>
>

export interface ComponentManifest {
  readonly manifestVersion: 2
  /** Lowercase letters, digits and `-`, starting with a letter; at most 40 characters. */
  readonly id: string
  readonly name: string
  /** Semantic version, such as `1.2.0`. */
  readonly version: string
  readonly description: LocalizedText
  readonly author?: string
  readonly homepage?: string
  readonly license?: string
  /** A Lucide icon name. */
  readonly icon?: string
  /** Semver range of audit versions it runs on, with an upper bound: `>=3.0.0 <4`. */
  readonly engines: { readonly audit: string }
  /** `boot`: loads before the server listens (auth providers), from the bundled folder only. */
  readonly phase?: "boot" | "ready"
  /** Server bundle, relative to the package root: one ES module with its dependencies bundled. */
  readonly server?: string
  /** Web bundle (`@audit/component-sdk/web`), relative to the package root; chunks beside it. */
  readonly web?: string
  readonly style?: string
  /** Folder of `*.sql` files, applied in name order, each once, in the component's own schema. */
  readonly migrations?: string
  readonly permissions: ReadonlyArray<ComponentPermission>
  /** Services of other components it cannot run without, by id and version range. */
  readonly requires?: Readonly<Record<string, string>>
  /** Services it uses when present. */
  readonly optional?: Readonly<Record<string, string>>
  /**
   * Extension points of other components it implements, by id and the range of the owner's version:
   * `{ "assistant.tools": "^1.0.0" }`. Many components may implement one.
   */
  readonly implements?: Readonly<Record<string, string>>
  /** Services it offers, `<own id>.<name>` to version. */
  readonly provides?: Readonly<Record<string, string>>
  readonly contributes?: ComponentContributions
  readonly csp?: ComponentCsp
  readonly permissionsPolicy?: ReadonlyArray<"camera" | "microphone" | "display-capture">
}
