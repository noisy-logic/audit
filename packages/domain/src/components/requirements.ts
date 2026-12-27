/**
 * Whether a component's required services are there: each one offered by a running component at
 * a version in the required range. A component missing one is `blocked`, with this sentence as
 * its reason, and starts once its providers run.
 */
import type { ComponentManifest } from "./manifest.ts"
import { parseRange, parseVersion, satisfies } from "./semver.ts"

type Requiring = Pick<ComponentManifest, "id" | "requires" | "provides">

/**
 * Why `manifest` cannot start beside the `running` components, or `null` when it can. `installed`
 * (the others installed but not running) only makes the reason precise: which one would provide
 * the service, and whether it waits on this one in turn.
 */
export const missingRequirement = (
  manifest: Requiring,
  running: ReadonlyArray<Requiring>,
  installed: ReadonlyArray<Requiring> = [],
): string | null => {
  for (const [service, range] of Object.entries(manifest.requires ?? {})) {
    const wanted = parseRange(range)
    const provider = running.find(
      (candidate) => candidate.id !== manifest.id && candidate.provides?.[service] !== undefined,
    )
    if (provider === undefined || wanted === null) {
      const waiting = installed.find(
        (candidate) => candidate.id !== manifest.id && candidate.provides?.[service] !== undefined,
      )
      if (waiting === undefined) {
        return `It requires ${service} ${range}, which no running component provides`
      }
      const circular = Object.keys(waiting.requires ?? {}).some((other) =>
        other.startsWith(`${manifest.id}.`),
      )
      return circular
        ? `It requires ${service} ${range} from ${waiting.id}, which requires a service of ${manifest.id} in turn: neither can start until one of them drops that requirement`
        : `It requires ${service} ${range}, which ${waiting.id} provides but is not running`
    }
    const version = parseVersion(provider.provides?.[service] ?? "")
    if (version === null || !satisfies(version, wanted)) {
      return `It requires ${service} ${range}; ${provider.id} provides ${provider.provides?.[service]}`
    }
  }
  return null
}
