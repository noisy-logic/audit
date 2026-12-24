/**
 * `audit-component.json`, checked. `@audit/component-sdk/manifest` types it for authors; this is the
 * server's reading of it, which refuses anything the types do not describe (an unknown key, a
 * `script-src` entry, a wildcard origin) rather than ignoring it.
 */
import { Schema } from "effect"
import { parseRange, parseVersion } from "./semver.ts"

/** Lowercase letters, digits and `-`, starting with a letter; at most 40 characters. */
export const ComponentId = Schema.String.check(
  Schema.makeFilter<string>((id) =>
    /^[a-z][a-z0-9-]{0,39}$/.test(id) && !id.endsWith("-")
      ? undefined
      : "must be lowercase letters, digits and -, start with a letter and be at most 40 characters",
  ),
)
export type ComponentId = typeof ComponentId.Type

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

export const ComponentContributions = Schema.Struct({
  navigation: Schema.optionalKey(
    Schema.Array(Schema.Struct({ page: PagePath, label: LocalizedText, icon: Text(64) })).check(
      Schema.isMaxLength(20),
    ),
  ),
  pages: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        path: PagePath,
        title: LocalizedText,
        layout: Schema.optionalKey(Schema.Literals(["page", "full"])),
      }),
    ).check(Schema.isMaxLength(100)),
  ),
  settings: Schema.optionalKey(Schema.Array(Schema.Literals(["workspace", "user"]))),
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
  search: Schema.optionalKey(Schema.Struct({ title: LocalizedText })),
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

const ManifestFields = Schema.Struct({
  manifestVersion: Schema.Literal(1),
  id: ComponentId,
  name: Text(80),
  version: SemanticVersion,
  description: LocalizedText,
  author: Schema.optionalKey(Text(200)),
  homepage: Schema.optionalKey(Text(500)),
  license: Schema.optionalKey(Text(100)),
  engines: Schema.Struct({ audit: VersionRange }),
  server: Schema.optionalKey(PackagePath),
  web: Schema.optionalKey(PackagePath),
  style: Schema.optionalKey(PackagePath),
  migrations: Schema.optionalKey(PackagePath),
  permissions: Schema.Array(ComponentPermission),
  contributes: Schema.optionalKey(ComponentContributions),
  csp: Schema.optionalKey(ComponentCsp),
  permissionsPolicy: Schema.optionalKey(Schema.Array(ComponentPermissionsPolicy)),
})

/** Every navigation entry opens a declared page. */
export const ComponentManifest = ManifestFields.check(
  Schema.makeFilter<typeof ManifestFields.Type>((manifest) => {
    const pages = new Set(manifest.contributes?.pages?.map((page) => page.path))
    const missing = manifest.contributes?.navigation?.find((entry) => !pages.has(entry.page))
    return missing === undefined
      ? undefined
      : `navigation opens ${missing.page}, which is not among contributes.pages`
  }),
)
export type ComponentManifest = typeof ComponentManifest.Type

/** The manifest's file name, at the root of every package. */
export const MANIFEST_FILE = "audit-component.json"
