/**
 * The manifest declares, the code implements: what a component's server registers while it starts
 * must be exactly what its manifest declares. The owner agreed to the manifest, and the web app
 * builds from it without running the code, so neither side may add or drop anything.
 */
import type { ComponentManifest } from "./manifest.ts"

/** What a component's server registered by the end of `activate`. */
export interface Registered {
  readonly itemTypes: ReadonlyArray<string>
  readonly links: ReadonlyArray<string>
  readonly hooks: ReadonlyArray<string>
  readonly transformers: ReadonlyArray<string>
  readonly jobs: ReadonlyArray<string>
  /** Event subscriptions, `durable` or not. */
  readonly events: ReadonlyArray<{ readonly type: string; readonly durable: boolean }>
  readonly services: ReadonlyArray<string>
  /** Extension points of other components it implements (`host.services.implement`). */
  readonly implementations: ReadonlyArray<string>
  readonly cli: ReadonlyArray<string>
  readonly seed: boolean
  readonly ranker: boolean
  readonly search: boolean
  /** It registered a sign-in provider (`host.auth.provider`). */
  readonly signIn: boolean
  /** Hook paths it serves (`host.http.hook`), which its aliases must be among. */
  readonly hookPaths: ReadonlyArray<string>
}

export const nothingRegistered: Registered = {
  itemTypes: [],
  links: [],
  hooks: [],
  transformers: [],
  jobs: [],
  events: [],
  services: [],
  implementations: [],
  cli: [],
  seed: false,
  ranker: false,
  search: false,
  signIn: false,
  hookPaths: [],
}

const compare = (
  what: string,
  declared: ReadonlyArray<string>,
  registered: ReadonlyArray<string>,
): Array<string> => [
  ...declared
    .filter((name) => !registered.includes(name))
    .map((name) => `declares ${what} ${name} but its code does not register it`),
  ...[...new Set(registered)]
    .filter((name) => !declared.includes(name))
    .map((name) => `registers ${what} ${name}, which its manifest does not declare`),
]

const flag = (what: string, declared: boolean, registered: boolean): Array<string> =>
  declared === registered
    ? []
    : [
        declared
          ? `declares ${what} but its code does not provide one`
          : `provides ${what}, which its manifest does not declare`,
      ]

/**
 * Every difference between what `manifest` declares and what the code `registered`, each as a
 * sentence; none when they match.
 */
export const contributionProblems = (
  manifest: ComponentManifest,
  registered: Registered,
): ReadonlyArray<string> => {
  const contributes = manifest.contributes ?? {}
  const events = (durable: boolean) =>
    (contributes.events?.subscribe ?? [])
      .filter((event) => (event.durable ?? false) === durable)
      .map((event) => event.type)
  const registeredEvents = (durable: boolean) =>
    registered.events.filter((event) => event.durable === durable).map((event) => event.type)
  const hookPaths = new Set(registered.hookPaths)
  return [
    ...compare(
      "item type",
      contributes.itemTypes?.map((type) => type.name) ?? [],
      registered.itemTypes,
    ),
    ...compare("link provider", contributes.links?.map((link) => link.id) ?? [], registered.links),
    ...compare("hook", contributes.hooks ?? [], registered.hooks),
    ...compare("transformer", contributes.transformers ?? [], registered.transformers),
    ...compare("job", contributes.jobs?.map((job) => job.name) ?? [], registered.jobs),
    ...compare("event", events(false), registeredEvents(false)),
    ...compare("durable event", events(true), registeredEvents(true)),
    ...compare("service", Object.keys(manifest.provides ?? {}), registered.services),
    ...compare(
      "implementation of",
      Object.keys(manifest.implements ?? {}),
      registered.implementations,
    ),
    ...compare("command", contributes.cli?.map((command) => command.name) ?? [], registered.cli),
    ...flag("demo data", contributes.seed === true, registered.seed),
    ...flag("a search ranker", contributes.ranker === true, registered.ranker),
    ...flag("search results", contributes.search !== undefined, registered.search),
    ...flag("a sign-in provider", contributes.signIn === true, registered.signIn),
    ...(contributes.aliases ?? [])
      .filter((alias) => !hookPaths.has(alias.path))
      .map((alias) => `declares alias ${alias.path} but registers no hook for that path`),
  ]
}
