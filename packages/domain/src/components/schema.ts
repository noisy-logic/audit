/**
 * Components as the API shows them: installed and bundled packages for the owner, the enabled
 * ones for the web client, component search results and durable event queues.
 */
import { Schema } from "effect"
import { UserId, Uuid } from "../ids.ts"
import { Locale } from "../identity/schema.ts"
import { LocalizedText as CatalogText } from "../roles/schema.ts"
import {
  ComponentContributions,
  ComponentId,
  ComponentManifest,
  ComponentPermission,
  ComponentPermissionsPolicy,
  LocalizedText,
} from "./manifest.ts"

/** A package is at most this large as uploaded. */
export const COMPONENT_MAX_PACKED_BYTES = 25 * 1024 * 1024
/** The files of a package together, unpacked. */
export const COMPONENT_MAX_UNPACKED_BYTES = 100 * 1024 * 1024
export const COMPONENT_MAX_ENTRIES = 5000
export const COMPONENT_MAX_MANIFEST_BYTES = 256 * 1024

/**
 * `enabled`: wanted running and running (or about to, at start). `failed`: wanted running, but it
 * did not load or activate; it is tried again at the next start. `blocked`: wanted running, but a
 * service it requires is missing; it starts once its provider does. `disabled`: turned off, by the
 * owner or by an update that failed after its migrations ran. `uninstalled`: its code is gone,
 * its schema and secrets stay until it is purged.
 */
export const ComponentStatus = Schema.Literals([
  "enabled",
  "disabled",
  "failed",
  "blocked",
  "uninstalled",
])
export type ComponentStatus = typeof ComponentStatus.Type

export const ComponentSource = Schema.Literals(["bundled", "upload"])
export type ComponentSource = typeof ComponentSource.Type

/**
 * One permission a package asks for and what it lets the package do, in every language. Each is
 * checked by the host API, not a sandbox (`ComponentConsent.enforcement`).
 */
export const ComponentPermissionInfo = Schema.Struct({
  permission: ComponentPermission,
  title: CatalogText,
  description: CatalogText,
})
export type ComponentPermissionInfo = typeof ComponentPermissionInfo.Type

export const InstalledComponent = Schema.Struct({
  id: ComponentId,
  name: Schema.String,
  version: Schema.String,
  description: LocalizedText,
  author: Schema.NullOr(Schema.String),
  homepage: Schema.NullOr(Schema.String),
  permissions: Schema.Array(ComponentPermissionInfo),
  status: ComponentStatus,
  lastError: Schema.NullOr(Schema.String),
  source: ComponentSource,
  /**
   * When the server took it over from a built-in feature at an upgrade, with no owner accepting
   * its permissions; `null` when the owner installed it.
   */
  adoptedAt: Schema.NullOr(Schema.Date),
  /** Whether this server instance is running it now. */
  active: Schema.Boolean,
  installedAt: Schema.Date,
  updatedAt: Schema.Date,
})
export type InstalledComponent = typeof InstalledComponent.Type

/** A package in the server's bundled components folder. */
export const BundledComponent = Schema.Struct({
  file: Schema.String,
  /** `null` when the package could not be read; `problem` says why. */
  id: Schema.NullOr(ComponentId),
  name: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  description: Schema.NullOr(LocalizedText),
  permissions: Schema.Array(ComponentPermissionInfo),
  /** Why it cannot be installed (invalid package, other audit version), or `null`. */
  problem: Schema.NullOr(Schema.String),
})
export type BundledComponent = typeof BundledComponent.Type

/**
 * An official component this build came with (a bundled package whose id is reserved for the
 * official ones), as the setup screen and the component store list it, in one reader's language.
 * Packages an organization adds to the bundled folder itself are not official.
 */
export const OfficialComponent = Schema.Struct({
  id: ComponentId,
  /** Its package in the bundled folder: what `inspect` and `install` take to turn it on later. */
  file: Schema.String,
  name: Schema.String,
  version: Schema.String,
  /** What it is for. */
  description: Schema.String,
  /** A Lucide icon name, or `null`. */
  icon: Schema.NullOr(Schema.String),
  /** What it asks for, each permission explained. */
  permissions: Schema.Array(
    Schema.Struct({
      permission: ComponentPermission,
      title: Schema.String,
      description: Schema.String,
    }),
  ),
  /**
   * It signs people in: it takes over sign-in only at the next start and needs its settings first,
   * so the setup does not offer it; the store does.
   */
  signIn: Schema.Boolean,
  /** Its state here; `null` when it is not installed. */
  status: Schema.NullOr(ComponentStatus),
})
export type OfficialComponent = typeof OfficialComponent.Type

/** The official components, in `locale`. */
export const OfficialComponents = Schema.Struct({
  locale: Locale,
  /** `COMPONENTS=false`: none can be turned on, at setup or later. */
  safeMode: Schema.Boolean,
  components: Schema.Array(OfficialComponent),
})
export type OfficialComponents = typeof OfficialComponents.Type

/** Which language the official components are named in; the reader's own when absent. */
export const OfficialComponentsQuery = Schema.Struct({ locale: Schema.optionalKey(Locale) })
export type OfficialComponentsQuery = typeof OfficialComponentsQuery.Type

export const ComponentAdminList = Schema.Struct({
  installed: Schema.Array(InstalledComponent),
  available: Schema.Array(BundledComponent),
  /** `COMPONENT_UPLOADS=true`: packages may be uploaded, not only taken from the bundled folder. */
  uploads: Schema.Boolean,
  /** `COMPONENTS=false`: nothing loads. */
  safeMode: Schema.Boolean,
})
export type ComponentAdminList = typeof ComponentAdminList.Type

/** What the web client needs to load an enabled component; no secrets, no server paths. */
export const EnabledComponent = Schema.Struct({
  id: ComponentId,
  version: Schema.String,
  name: Schema.String,
  /** A Lucide icon name: the mark of its pages when no navigation entry names one. */
  icon: Schema.optionalKey(Schema.String),
  contributes: ComponentContributions,
  permissionsPolicy: Schema.Array(ComponentPermissionsPolicy),
  /**
   * `/components/<id>/<package sha256>/<file>`, or `null` without a web bundle or stylesheet. The
   * hash names the bytes, so a browser never keeps an older package's file.
   */
  web: Schema.NullOr(Schema.String),
  style: Schema.NullOr(Schema.String),
  /**
   * What the component tells the interface of the person asking (`host.http.availability`), as
   * JSON: the assistant's says whether there is AI for them. `null` when it tells nothing, failed
   * or took too long.
   */
  availability: Schema.Unknown,
})
export type EnabledComponent = typeof EnabledComponent.Type

/** A person's consent that a component acts for them in its jobs, for them to review and revoke. */
export const ComponentDelegation = Schema.Struct({
  id: Schema.String,
  componentId: ComponentId,
  /** Who gave it. */
  userId: UserId,
  /** What the component said it needs it for. */
  purpose: Schema.String,
  createdAt: Schema.Date,
  revokedAt: Schema.NullOr(Schema.Date),
})
export type ComponentDelegation = typeof ComponentDelegation.Type

/** Whose delegations an admin lists: one person's, or everyone's without `userId`. */
export const DelegationsQuery = Schema.Struct({ userId: Schema.optionalKey(UserId) })
export type DelegationsQuery = typeof DelegationsQuery.Type

export const BundledFileName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.zip$/),
)

/** A package's SHA-256, lowercase hex. */
export const PackageHash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))

export const InspectBundledInput = Schema.Struct({ file: BundledFileName })
export type InspectBundledInput = typeof InspectBundledInput.Type

/** One place a component adds to the interface, as the owner reviews it. */
export const ComponentInterfacePlace = Schema.Struct({
  place: Schema.Literals([
    "navigation",
    "page",
    "settings",
    "command",
    "shortcut",
    "slash-command",
    "doc-block",
    "menu",
    "section",
    "side-view",
    "project-view",
    "panel",
    "action",
    "item-page",
    "embed",
    "link-card",
    "sign-in",
  ]),
  /** The page path, id, type, keys or scope that names it. */
  name: Schema.String,
  /** What it is called, when it has a title of its own. */
  title: Schema.NullOr(LocalizedText),
})
export type ComponentInterfacePlace = typeof ComponentInterfacePlace.Type

/** Everything a manifest adds to the interface, in the order the owner reads it. */
export const interfacePlaces = (
  manifest: ComponentManifest,
): ReadonlyArray<ComponentInterfacePlace> => {
  const contributes = manifest.contributes ?? {}
  const place = (
    kind: ComponentInterfacePlace["place"],
    name: string,
    title: LocalizedText | null = null,
  ): ComponentInterfacePlace => ({ place: kind, name, title })
  const settings = contributes.settings ?? {}
  return [
    ...(contributes.navigation ?? []).map((entry) => place("navigation", entry.page, entry.label)),
    ...(contributes.pages ?? []).map((page) => place("page", page.path, page.title)),
    ...(["workspace", "user", "project"] as const)
      .filter((scope) => settings[scope] !== undefined || settings.panels?.includes(scope))
      .map((scope) => place("settings", scope)),
    ...(contributes.commands ?? []).map((command) => place("command", command.id, command.title)),
    ...(contributes.shortcuts ?? []).map((entry) => place("shortcut", entry.keys)),
    ...(contributes.slashCommands ?? []).map((command) =>
      place("slash-command", command.id, command.title),
    ),
    ...(contributes.docBlocks ?? []).map((block) => place("doc-block", block.type, block.title)),
    ...(contributes.menus ?? []).map((menu) => place("menu", menu.id, menu.title)),
    ...(contributes.sections ?? []).map((section) =>
      place("section", `${section.on}:${section.id}`, section.title),
    ),
    ...(contributes.sideViews ?? []).map((view) => place("side-view", view.id, view.title)),
    ...(contributes.projectViews ?? []).map((view) => place("project-view", view.id, view.title)),
    ...(contributes.panels ?? []).map((panel) => place("panel", panel.id, panel.title)),
    ...(contributes.actions ?? []).map((action) => place("action", action.id, action.title)),
    ...(contributes.itemTypes ?? []).flatMap((type) => [
      ...(type.page === undefined ? [] : [place("item-page", type.name, type.title)]),
      ...(type.embed === true ? [place("embed", type.name, type.title)] : []),
    ]),
    ...(contributes.links ?? [])
      .filter((link) => link.card === true)
      .map((link) => place("link-card", link.id, link.title)),
    ...(contributes.signIn === true && manifest.web !== undefined
      ? [place("sign-in", manifest.id)]
      : []),
  ]
}

/**
 * What the owner reviews before a package runs (`inspect`): its manifest, its hash, each
 * permission it asks for, explained, and every place it adds to the interface. Installing or
 * updating it then needs that `sha256` and the permissions the owner accepted.
 */
export const ComponentConsent = Schema.Struct({
  manifest: ComponentManifest,
  sha256: PackageHash,
  permissions: Schema.Array(ComponentPermissionInfo),
  /** The version installed now, when this package would update it. */
  installed: Schema.NullOr(
    Schema.Struct({ version: Schema.String, permissions: Schema.Array(ComponentPermission) }),
  ),
  /** What it asks for that the installed version did not: an update waits until these are accepted. */
  added: Schema.Array(ComponentPermission),
  /** Where it shows in the interface (`interfacePlaces`). */
  interface: Schema.Array(ComponentInterfacePlace),
  /** How the permissions are enforced: checked by the host API, not a sandbox. */
  enforcement: CatalogText,
})
export type ComponentConsent = typeof ComponentConsent.Type

/** The package the owner inspected and the permissions they accepted for it. */
const Consent = {
  sha256: PackageHash,
  permissions: Schema.Array(ComponentPermission),
}

export const InstallBundledInput = Schema.Struct({ file: BundledFileName, ...Consent })
export type InstallBundledInput = typeof InstallBundledInput.Type

/** Purging cannot be undone, so the owner types the component's id to confirm it. */
export const PurgeComponentInput = Schema.Struct({ confirm: Schema.String })
export type PurgeComponentInput = typeof PurgeComponentInput.Type

export const ComponentSearchQuery = Schema.Struct({
  q: Schema.String.check(Schema.isMaxLength(200)),
})
export type ComponentSearchQuery = typeof ComponentSearchQuery.Type

export const ComponentSearchHit = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  snippet: Schema.String,
  /** Page path below `/x/<componentId>`. */
  path: Schema.String,
  updatedAt: Schema.Date,
})
export type ComponentSearchHit = typeof ComponentSearchHit.Type

/** One component's results, under the title its manifest gives its group. */
export const ComponentSearchGroup = Schema.Struct({
  componentId: ComponentId,
  title: LocalizedText,
  hits: Schema.Array(ComponentSearchHit),
})
export type ComponentSearchGroup = typeof ComponentSearchGroup.Type

/** A durable event a component's handler failed on at every attempt; the owner may retry it. */
export const FailedComponentEvent = Schema.Struct({
  eventId: Uuid,
  /** `TaskChanged`, or another component's `<id>:<name>`. */
  type: Schema.String,
  /** The item it is about; later events about it wait behind it. */
  itemId: Schema.NullOr(Uuid),
  attempts: Schema.Int,
  error: Schema.NullOr(Schema.String),
  failedAt: Schema.Date,
  createdAt: Schema.Date,
})
export type FailedComponentEvent = typeof FailedComponentEvent.Type

/** A component's queue of durable events: how many wait, and those that failed for good. */
export const ComponentBacklog = Schema.Struct({
  waiting: Schema.Int,
  failed: Schema.Array(FailedComponentEvent),
})
export type ComponentBacklog = typeof ComponentBacklog.Type

/** One failed event to put back in the queue, or every failed one without `eventId`. */
export const RetryComponentEventsInput = Schema.Struct({ eventId: Schema.optionalKey(Uuid) })
export type RetryComponentEventsInput = typeof RetryComponentEventsInput.Type
