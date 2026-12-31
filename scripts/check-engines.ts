/**
 * `bun run check:engines`: fails when a bundled component would refuse the next release.
 *
 * The server refuses a component whose `engines.audit` range does not include its own version, at
 * install and at every start. The next version is the server's (`apps/server/package.json`) bumped
 * by the pending changesets (`.changeset/*.md`; every `@audit/*` package moves together, so the
 * largest bump wins). Each folder under `components/` with an `audit-component.json` is bundled
 * with the image, and must accept that version.
 *
 * It also fails when a component changed since the last release but kept its version: a workspace
 * that has it is offered an update only to a higher version, so it would never get the change.
 */
import { parseRange, parseVersion, satisfies } from "../packages/domain/src/components/semver.ts"
import { readdir } from "node:fs/promises"
import { join } from "node:path"

const root = join(import.meta.dir, "..")

type Bump = "major" | "minor" | "patch"
const ORDER: ReadonlyArray<Bump> = ["patch", "minor", "major"]

/** The bumps a changeset's front matter gives `@audit/*` packages. */
export const bumpsOf = (changeset: string): ReadonlyArray<Bump> => {
  const front = /^---\n([\s\S]*?)\n---/.exec(changeset)?.[1] ?? ""
  return [...front.matchAll(/^\s*["']?@audit\/[^"':]+["']?\s*:\s*(major|minor|patch)\s*$/gm)].map(
    (match) => match[1] as Bump,
  )
}

/** `version` bumped by the largest of `bumps`, or unchanged without any. */
export const nextVersion = (version: string, bumps: ReadonlyArray<Bump>): string => {
  const parsed = parseVersion(version)
  if (parsed === null) throw new Error(`Not a version: ${version}`)
  const largest = bumps.reduce<Bump | null>(
    (top, bump) => (top === null || ORDER.indexOf(bump) > ORDER.indexOf(top) ? bump : top),
    null,
  )
  const { major, minor, patch } = parsed
  switch (largest) {
    case null:
      return `${major}.${minor}.${patch}`
    case "major":
      return `${major + 1}.0.0`
    case "minor":
      return `${major}.${minor + 1}.0`
    case "patch":
      return `${major}.${minor}.${patch + 1}`
  }
}

/** The ranges of components that refuse `version`, as messages. */
export const refusals = (
  version: string,
  components: ReadonlyArray<{ readonly id: string; readonly range: string }>,
): ReadonlyArray<string> => {
  const parsed = parseVersion(version)
  if (parsed === null) throw new Error(`Not a version: ${version}`)
  return components.flatMap(({ id, range }) => {
    const parsedRange = parseRange(range)
    if (parsedRange === null) return [`${id}: engines.audit "${range}" is not a valid range`]
    return satisfies(parsed, parsedRange)
      ? []
      : [`${id}: engines.audit "${range}" refuses audit ${version}`]
  })
}

/** The components whose files changed since `release` under the version they had there. */
export const unbumped = (
  release: string,
  components: ReadonlyArray<{
    readonly id: string
    readonly version: string
    /** Its version in the last release; `null` when it was not part of it. */
    readonly released: string | null
    readonly changed: boolean
  }>,
): ReadonlyArray<string> =>
  components.flatMap(({ id, version, released, changed }) =>
    changed && released === version
      ? [
          `${id}: changed since ${release}, but is still ${version}; raise it in audit-component.json`,
        ]
      : [],
  )

const git = (...args: ReadonlyArray<string>) => {
  const { exitCode, stdout } = Bun.spawnSync(["git", ...args], { cwd: root, stderr: "ignore" })
  return { ok: exitCode === 0, text: stdout.toString().trim() }
}

if (import.meta.main) {
  const server = (await Bun.file(join(root, "apps/server/package.json")).json()) as {
    version: string
  }
  const changesetDir = join(root, ".changeset")
  const bumps: Bump[] = []
  for (const name of await readdir(changesetDir)) {
    if (!name.endsWith(".md") || name === "README.md") continue
    bumps.push(...bumpsOf(await Bun.file(join(changesetDir, name)).text()))
  }
  const version = nextVersion(server.version, bumps)
  const components: Array<{ id: string; range: string }> = []
  const release = git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*")
  if (!release.ok) throw new Error("No release tag found; fetch the tags (git fetch --tags)")
  const versions: Array<Parameters<typeof unbumped>[1][number]> = []
  for (const folder of await readdir(join(root, "components"))) {
    const manifest = Bun.file(join(root, "components", folder, "audit-component.json"))
    if (!(await manifest.exists())) continue
    const { id, version, engines } = (await manifest.json()) as {
      id: string
      version: string
      engines: { audit: string }
    }
    components.push({ id, range: engines.audit })
    const path = `components/${folder}`
    const then = git("show", `${release.text}:${path}/audit-component.json`)
    versions.push({
      id,
      version,
      released: then.ok ? (JSON.parse(then.text) as { version: string }).version : null,
      // Its tests are not in the package.
      changed: !git("diff", "--quiet", release.text, "--", path, `:!${path}/test`).ok,
    })
  }
  const refused = [...refusals(version, components), ...unbumped(release.text, versions)]
  console.log(
    `audit ${server.version} → ${version} with the pending changesets; ${components.length} bundled component(s)`,
  )
  for (const line of refused) console.error(line)
  if (refused.length > 0) process.exit(1)
}
