/**
 * `audit-component.json`, at the root of every component package. It is plain data: the app lists
 * a component, its navigation and its pages without running its code.
 */

/** One text for every language, or one per locale (`en` is the fallback). */
export type LocalizedText = string | ({ readonly en: string } & Readonly<Record<string, string>>)

/**
 * What a component says it does, shown to the owner before it is installed. A component runs with
 * the server's full rights: this list informs, it does not restrict.
 */
export type ComponentPermission =
  /** Reads names, emails and roles of members. */
  | "members.read"
  /** Reads projects, tasks, docs, chats or events. */
  | "content.read"
  /** Creates or changes projects, tasks, docs, chats or events. */
  | "content.write"
  /** Contacts other servers. */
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
}

export interface ComponentPage {
  /** Path below `/x/<id>`, such as `/` or `/message/:messageId`. */
  readonly path: string
  readonly title: LocalizedText
  /**
   * `page` (default): the app gives it the padded, centred column of its own pages; start it with
   * `PageHeader`. `full`: the whole content area edge to edge, for panes the page lays out itself.
   */
  readonly layout?: "page" | "full"
}

export interface ComponentSlashCommand {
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

export interface ComponentContributions {
  readonly navigation?: ReadonlyArray<ComponentNavigation>
  readonly pages?: ReadonlyArray<ComponentPage>
  /** Which settings panels the web module provides. */
  readonly settings?: ReadonlyArray<"workspace" | "user">
  readonly slashCommands?: ReadonlyArray<ComponentSlashCommand>
  readonly docBlocks?: ReadonlyArray<ComponentDocBlock>
  /** Title of the component's group in search results; its server module provides the results. */
  readonly search?: { readonly title: LocalizedText }
}

/** Additions to the Content-Security-Policy while the component is enabled. */
export type ComponentCsp = Partial<
  Record<"connect-src" | "img-src" | "media-src" | "frame-src", ReadonlyArray<string>>
>

export interface ComponentManifest {
  readonly manifestVersion: 1
  /** Lowercase letters, digits and `-`, starting with a letter; at most 40 characters. */
  readonly id: string
  readonly name: string
  /** Semantic version, such as `1.2.0`. */
  readonly version: string
  readonly description: LocalizedText
  readonly author?: string
  readonly homepage?: string
  readonly license?: string
  /** Semver range of audit versions it runs on, such as `>=3.0.0 <4`. */
  readonly engines: { readonly audit: string }
  /** Server bundle, relative to the package root: one ES module with its dependencies bundled. */
  readonly server?: string
  /** Web bundle, relative to the package root. */
  readonly web?: string
  /** Stylesheet loaded with the web bundle. */
  readonly style?: string
  /** Folder of `*.sql` files, applied in name order, each once, in the component's own schema. */
  readonly migrations?: string
  readonly permissions: ReadonlyArray<ComponentPermission>
  readonly contributes?: ComponentContributions
  readonly csp?: ComponentCsp
  /** Browser features the component's pages may use. */
  readonly permissionsPolicy?: ReadonlyArray<"camera" | "microphone" | "display-capture">
}
