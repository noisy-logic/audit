/**
 * Components as the API shows them: installed and bundled packages for the owner, the enabled
 * ones for the web client, component search results and durable event queues.
 */
import { Schema } from "effect"
import { UserId, Uuid } from "../ids.ts"
import {
  ComponentContributions,
  ComponentId,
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

export const InstalledComponent = Schema.Struct({
  id: ComponentId,
  name: Schema.String,
  version: Schema.String,
  description: LocalizedText,
  author: Schema.NullOr(Schema.String),
  homepage: Schema.NullOr(Schema.String),
  permissions: Schema.Array(ComponentPermission),
  status: ComponentStatus,
  lastError: Schema.NullOr(Schema.String),
  source: ComponentSource,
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
  permissions: Schema.Array(ComponentPermission),
  /** Why it cannot be installed (invalid package, other audit version), or `null`. */
  problem: Schema.NullOr(Schema.String),
})
export type BundledComponent = typeof BundledComponent.Type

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
  contributes: ComponentContributions,
  permissionsPolicy: Schema.Array(ComponentPermissionsPolicy),
  /**
   * `/components/<id>/<package sha256>/<file>`, or `null` without a web bundle or stylesheet. The
   * hash names the bytes, so a browser never keeps an older package's file.
   */
  web: Schema.NullOr(Schema.String),
  style: Schema.NullOr(Schema.String),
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

/**
 * The owner proves it is them again: their password, or a current two-factor code for an account
 * without one.
 */
export const ReauthProof = Schema.Struct({
  password: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
  totpCode: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{6}$/))),
})
export type ReauthProof = typeof ReauthProof.Type

export const BundledFileName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.zip$/),
)

export const InstallBundledInput = Schema.Struct({
  file: BundledFileName,
  ...ReauthProof.fields,
})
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
