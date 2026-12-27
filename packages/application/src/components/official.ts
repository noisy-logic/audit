/**
 * The official components this build came with: the bundled packages whose id is reserved for an
 * official component (`isReservedComponentId`), newest version of each. The setup screen offers
 * them and the component store lists them, in the reader's language. A package an organization
 * adds to the bundled folder itself is not official: it is installed like any other.
 */
import { isReservedComponentId, type LocalizedText } from "@audit/domain/components/manifest"
import type { OfficialComponent, OfficialComponents } from "@audit/domain/components/schema"
import type { Locale } from "@audit/domain/identity/schema"
import { compareVersions, parseVersion } from "@audit/domain/components/semver"
import { Conflict } from "@audit/domain/errors"
import { isLocale, matchLocale } from "@audit/i18n"
import { Effect } from "effect"
import { Authz } from "../authz.ts"
import { currentUser } from "../current-user.ts"
import { IdentityStore } from "../identity/ports.ts"
import { AppConfig } from "../shared/config.ts"
import { permissionInfo } from "./consent.ts"
import { inspectPackage, type InspectedPackage } from "./package.ts"
import { ComponentBundles, ComponentRuntime, ComponentStore } from "./ports.ts"

/** An official package of the bundled folder, checked. */
export interface OfficialPackage {
  readonly file: string
  readonly inspected: InspectedPackage
}

/**
 * The official packages of the bundled folder by id, the newest of each. A package that cannot be
 * read or does not fit this version is left out: the owner's list of bundled packages says why.
 */
export const officialPackages = Effect.gen(function* () {
  const bundles = yield* ComponentBundles
  const version = (yield* ComponentRuntime).version
  const found = new Map<string, OfficialPackage>()
  for (const file of yield* bundles.list()) {
    const zip = yield* bundles.open(file)
    if (zip === undefined) continue
    const inspected = yield* Effect.option(inspectPackage(zip, version))
    if (inspected._tag === "None") continue
    const { manifest } = inspected.value
    if (!isReservedComponentId(manifest.id)) continue
    const before = found.get(manifest.id)
    if (
      before === undefined ||
      compareVersions(
        parseVersion(manifest.version)!,
        parseVersion(before.inspected.manifest.version)!,
      ) > 0
    ) {
      found.set(manifest.id, { file, inspected: inspected.value })
    }
  }
  return found as ReadonlyMap<string, OfficialPackage>
})

/** Whether the setup offers it: everything but a sign-in provider, which loads before sign-in. */
export const offeredAtSetup = (official: OfficialPackage) =>
  (official.inspected.manifest.phase ?? "ready") !== "boot"

const textIn = (text: LocalizedText, locale: Locale) =>
  typeof text === "string" ? text : (text[locale] ?? text.en ?? "")

/**
 * The official components in `locale`, with their state here, by name; `atSetup` keeps those the
 * setup offers.
 */
export const officialComponents = (locale: Locale, atSetup: boolean) =>
  Effect.gen(function* () {
    const config = yield* AppConfig
    const store = yield* ComponentStore
    const status = new Map((yield* store.list()).map((row) => [row.id as string, row.status]))
    const components: Array<OfficialComponent> = []
    for (const official of (yield* officialPackages).values()) {
      if (atSetup && !offeredAtSetup(official)) continue
      const { manifest } = official.inspected
      const state = status.get(manifest.id)
      components.push({
        id: manifest.id,
        file: official.file,
        name: manifest.name,
        version: manifest.version,
        description: textIn(manifest.description, locale),
        icon: manifest.icon ?? null,
        permissions: permissionInfo(manifest.permissions).map((info) => ({
          permission: info.permission,
          title: info.title[locale] ?? info.title.en,
          description: info.description[locale] ?? info.description.en,
        })),
        signIn: !offeredAtSetup(official),
        status: state === undefined || state === "uninstalled" ? null : state,
      })
    }
    const answer: OfficialComponents = {
      locale,
      safeMode: !config.components,
      components: components.toSorted((a, b) => a.name.localeCompare(b.name, locale)),
    }
    return answer
  })

/**
 * The setup screen's list: what it offers, while the workspace is not set up; in `locale`, else
 * the first language of `acceptLanguage` (the browser's) this server speaks, else English.
 */
export const setupComponents = (locale: Locale | undefined, acceptLanguage: string | null) =>
  Effect.gen(function* () {
    if (yield* (yield* IdentityStore).workspaceExists()) {
      return yield* new Conflict({ message: "The workspace is already set up" })
    }
    const preferred = (acceptLanguage ?? "")
      .split(",")
      .map((part) => {
        const [tag = "", ...rest] = part.trim().split(";")
        const q = rest.find((param) => param.trim().startsWith("q="))
        return { tag: tag.trim(), q: q === undefined ? 1 : Number(q.trim().slice(2)) || 0 }
      })
      .filter((entry) => entry.q > 0)
      .toSorted((a, b) => b.q - a.q)
      .map((entry) => matchLocale(entry.tag))
      .find((match) => match !== undefined)
    return yield* officialComponents(locale ?? preferred ?? "en", true)
  })

/** The component store's list, for the owner: in `locale`, else their own language. */
export const storeComponents = (locale: Locale | undefined) =>
  Effect.gen(function* () {
    yield* (yield* Authz).requireCapability("components.manage")
    const userId = yield* currentUser("components.manage")
    const own = locale ?? (yield* (yield* IdentityStore).findProfile(userId))?.locale ?? undefined
    return yield* officialComponents(own !== undefined && isLocale(own) ? own : "en", false)
  })
