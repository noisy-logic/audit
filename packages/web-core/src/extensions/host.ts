/**
 * The host of installed components' web halves. It follows the list of enabled components
 * (`sync`): a new one's entry module loads (its pages' code only when a page opens, see
 * `slots.ts`), one turned off has its places taken away and its stylesheet removed, and an update
 * (a new package hash, so a new URL) drops the previous version before the new one loads.
 *
 * Once loaded, a component's places register through `registerWebFeature` while it says it is
 * `available` for the person; they go the moment it says otherwise, and come back when it says so
 * again. A component that fails to load, implements something its manifest does not declare (or
 * the other way round) or throws while answering is `failed` with a readable message, and only it:
 * the app goes on. `retry` loads it again.
 */
import type {
  ActionTarget,
  Availability,
  ComponentWeb,
  Readable,
  WebContext,
} from "@audit/component-sdk/web"
import type { ComponentContributions } from "@audit/domain/components/manifest"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { t } from "@lingui/core/macro"
import type { FeatureMenuEntry } from "../actions/entity.ts"
import { isOnline, subscribeOnline } from "../connection.ts"
import type { ItemRoute } from "../entity-links.ts"
import type { NotificationRoute } from "../inbox.ts"
import { type FeatureNavEntry, registerFeatureEntries } from "../navigation.ts"
import type { FeatureCommand } from "../palette/commands.ts"
import type { Shortcut } from "../shortcuts/keys.ts"
import { personKey } from "../person-storage.ts"
import { createStore, type Store } from "../store.ts"
import { toast } from "../toast.ts"
import { registerWebFeature, type WebFeature } from "../web-features.ts"
import type { FeatureSlashCommand } from "./slash-commands.ts"
import type { FeatureAction } from "./text-actions.ts"
import { componentHref, localized } from "./text.ts"

export type ComponentState =
  /** Not enabled (any more): its places are gone; an open page says so. */
  | { readonly status: "off"; readonly name: string | null }
  | { readonly status: "loading"; readonly component: EnabledComponent }
  | {
      readonly status: "ready"
      readonly component: EnabledComponent
      readonly web: ComponentWeb
      readonly context: WebContext
      /** Whether it says its places apply to the person now. */
      readonly available: boolean
      /** Whether the person's own settings show: available, or turned off by them alone. */
      readonly ownSettings: boolean
    }
  | { readonly status: "failed"; readonly component: EnabledComponent; readonly error: string }

export interface HostDeps {
  /** Publishes the modules a bundle takes from the app; the same promise every time. */
  readonly publishRuntime: () => Promise<void>
  /** Imports the entry module at `url`; `attempt` > 0 asks for a fresh copy after a failure. */
  readonly importModule: (url: string, attempt: number) => Promise<unknown>
  /**
   * Adds the component's stylesheet (replacing an older version's) and waits for it. Asked for
   * when a place of the component is first drawn (`style`), not when its entry loads.
   */
  readonly addStyle: (component: EnabledComponent) => Promise<void>
  readonly removeStyle: (componentId: string) => void
  readonly context: (component: EnabledComponent, availability: Readable<unknown>) => WebContext
  readonly locale: () => string
  /** How long an entry module may take to load. */
  readonly timeoutMs?: number
}

/**
 * The components whose places the person saw last time, on this device: while their code loads,
 * their navigation entries hold their rows, so the sidebar does not shift when they arrive. A
 * component never seen before reserves its rows too; one that was unavailable last time does not.
 */
const SHOWN_KEY = "audit.sidebar.components"
const shownLastTime = (): ReadonlySet<string> | undefined => {
  try {
    const raw = localStorage.getItem(personKey(SHOWN_KEY))
    return raw === null ? undefined : new Set(JSON.parse(raw) as ReadonlyArray<string>)
  } catch {
    return undefined
  }
}
const rememberShown = (componentId: string, shown: boolean) => {
  try {
    const ids = new Set(shownLastTime() ?? [])
    if (shown === ids.has(componentId)) return
    if (shown) ids.add(componentId)
    else ids.delete(componentId)
    localStorage.setItem(personKey(SHOWN_KEY), JSON.stringify([...ids]))
  } catch {
    // Storage refused (private mode): rows are only not reserved next time.
  }
}

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message !== "" ? error.message : String(error)

/** Calls a component's own code; what it throws is reported and shown, never thrown on. */
export const guarded = <A>(componentId: string, run: () => A): A | undefined => {
  try {
    const result = run()
    if (result instanceof Promise) {
      result.catch((error: unknown) => reportFailure(componentId, error))
    }
    return result
  } catch (error) {
    reportFailure(componentId, error)
    return undefined
  }
}

const reportFailure = (componentId: string, error: unknown) => {
  console.error(`Component ${componentId} failed`, error)
  toast({
    title: t`${componentId} could not do that`,
    description: messageOf(error),
    tone: "error",
  })
}

/** What a manifest declares, by the key `ComponentWeb` implements it under. */
const declared = (
  contributes: ComponentContributions,
): Readonly<Record<string, ReadonlyArray<string>>> => ({
  pages: contributes.pages?.map((page) => page.path) ?? [],
  settings: contributes.settings?.panels ?? [],
  docBlocks: contributes.docBlocks?.map((block) => block.type) ?? [],
  embeds:
    contributes.itemTypes?.filter((type) => type.embed === true).map((type) => type.name) ?? [],
  sections: contributes.sections?.map((section) => section.id) ?? [],
  linkCards: contributes.links?.filter((link) => link.card === true).map((link) => link.id) ?? [],
  sideViews: contributes.sideViews?.map((view) => view.id) ?? [],
  projectViews: contributes.projectViews?.map((view) => view.id) ?? [],
  taskMarks: contributes.taskMarks?.map((mark) => mark.id) ?? [],
  badges: contributes.navigation?.filter((entry) => entry.badge === true).map((e) => e.page) ?? [],
  commands: contributes.commands?.map((command) => command.id) ?? [],
  slashCommands: contributes.slashCommands?.map((command) => command.id) ?? [],
  menus: contributes.menus?.map((menu) => menu.id) ?? [],
  panels: contributes.panels?.map((panel) => panel.id) ?? [],
  actions: contributes.actions?.map((action) => action.id) ?? [],
})

/**
 * Why the host refuses `web` for this manifest: a place it implements and the manifest does not
 * declare, or one declared and not implemented. `null` when they agree.
 */
export const webMismatch = (
  contributes: ComponentContributions,
  web: ComponentWeb,
): string | null => {
  for (const [key, names] of Object.entries(declared(contributes))) {
    const implemented = Object.keys(
      (web as Readonly<Record<string, object | undefined>>)[key] ?? {},
    )
    const extra = implemented.find((name) => !names.includes(name))
    if (extra !== undefined)
      return t`Its web module has ${key} "${extra}", which its manifest does not declare.`
    const missing = names.find((name) => !implemented.includes(name))
    if (missing !== undefined)
      return t`Its manifest declares ${key} "${missing}", which its web module does not have.`
  }
  const kinds = contributes.notifications?.map((kind) => kind.kind) ?? []
  const foreign = Object.keys(web.notifications ?? {}).find((kind) => !kinds.includes(kind))
  if (foreign !== undefined)
    return t`Its web module opens notifications of kind "${foreign}", which its manifest does not declare.`
  const paths = contributes.pages?.map((page) => page.path) ?? []
  const unknownPage = Object.keys(web.reads ?? {}).find((path) => !paths.includes(path))
  if (unknownPage !== undefined)
    return t`Its web module names first reads of page "${unknownPage}", which its manifest does not declare.`
  if (web.signIn !== undefined && contributes.signIn !== true)
    return t`Its web module has a sign-in screen, but its manifest is not a sign-in provider.`
  return null
}

/** A shortcut's keys as the manifest writes them: `g m` one after another, `Mod+Shift+M` together. */
export const parseShortcut = (keys: string, run: () => void): Shortcut => {
  const handle = (event: KeyboardEvent) => {
    event.preventDefault()
    run()
  }
  if (keys.includes("+")) {
    const parts = keys.split("+").map((part) => part.trim().toLowerCase())
    const key = parts.at(-1) ?? ""
    return {
      chord: { key, shift: parts.includes("shift"), alt: parts.includes("alt") },
      run: handle,
    }
  }
  const sequence = keys.trim().split(/\s+/)
  return sequence.length > 1 ? { sequence, run: handle } : { keys: sequence, run: handle }
}

/** The stored type name of a component's item type or notification kind. */
const ownName = (componentId: string, entry: { readonly bare?: boolean }, name: string) =>
  entry.bare === true ? name : `${componentId}:${name}`

/**
 * A component's places in the navigation, from its manifest alone: known from the list of enabled
 * components, before its code loads. `badge` gives the count of a page that keeps one.
 */
export const navigationOf = (
  component: EnabledComponent,
  locale: () => string,
  badge?: (page: string) => Readable<number> | undefined,
): ReadonlyArray<FeatureNavEntry> => {
  const id = component.id
  const contributes = component.contributes
  const text = (value: Parameters<typeof localized>[0]) => () => localized(value, locale())
  const pages: ReadonlyArray<FeatureNavEntry> = (contributes.navigation ?? []).map((entry) => {
    const count = entry.badge === true ? badge?.(entry.page) : undefined
    return {
      id: `component:${id}:${entry.page}`,
      group: entry.group ?? "components",
      ...(entry.after === undefined ? {} : { after: entry.after }),
      label: text(entry.label),
      icon: entry.icon,
      path: componentHref(id, entry.page),
      places: ["sidebar", "palette"],
      ...(count === undefined
        ? {}
        : {
            liveBadge: {
              subscribe: count.subscribe,
              count: count.get,
              label: (count: number) => t`${count} new`,
            },
          }),
    }
  })
  // Its views of a project are listed with the project's own, before Settings.
  const views: ReadonlyArray<FeatureNavEntry> = (contributes.projectViews ?? []).map((view) => ({
    id: `component:${id}:view:${view.id}`,
    group: "project",
    after: "project-docs",
    label: text(view.title),
    icon: view.icon,
    path: `/p/$slug/x/${id}/${view.id}`,
    places: ["sidebar", "palette"],
  }))
  return [...pages, ...views]
}

/** Everything a ready, available component adds, as one feature. */
export const featureOf = (
  component: EnabledComponent,
  web: ComponentWeb,
  context: WebContext,
  locale: () => string,
): WebFeature => {
  const id = component.id
  const contributes = component.contributes
  const text = (value: Parameters<typeof localized>[0]) => () => localized(value, locale())
  const run = (work: () => unknown) => () => void guarded(id, work)
  const commands: ReadonlyArray<FeatureCommand> = (contributes.commands ?? []).map((command) => ({
    id: `${id}:${command.id}`,
    label: text(command.title),
    ...(component.contributes.navigation?.[0]?.icon === undefined
      ? {}
      : { icon: component.contributes.navigation[0].icon }),
    ...(command.keywords === undefined ? {} : { keywords: command.keywords }),
    run: run(() => web.commands?.[command.id]?.(context)),
  }))
  const navigation = navigationOf(component, locale, (page) =>
    guarded(id, () => web.badges?.[page]?.(context)),
  )
  const items: Record<string, ItemRoute> = {}
  for (const type of contributes.itemTypes ?? []) {
    const page = type.page
    if (page === undefined) continue
    items[ownName(id, type, type.name)] = {
      href: (item) => componentHref(id, page.replace(":id", encodeURIComponent(item.id))),
    }
  }
  const notifications: Record<string, NotificationRoute> = {}
  for (const kind of contributes.notifications ?? []) {
    const route = web.notifications?.[kind.kind]
    if (route === undefined) continue
    notifications[ownName(id, kind, kind.kind)] = (notification, read) =>
      guarded(id, () =>
        route({
          kind: kind.kind,
          entityId: notification.entityId,
          text: read,
        }),
      ) ?? null
  }
  const menuEntries: ReadonlyArray<FeatureMenuEntry> = (contributes.menus ?? []).map((menu) => ({
    id: `${id}:${menu.id}`,
    on: menu.on,
    label: text(menu.title),
    run: (target) => void guarded(id, () => web.menus?.[menu.id]?.(target, context)),
  }))
  const slashCommands: ReadonlyArray<FeatureSlashCommand> = (contributes.slashCommands ?? []).map(
    (command) => ({
      key: `${id}:${command.id}`,
      title: text(command.title),
      keywords: command.keywords ?? [],
      markdown: async () => {
        try {
          return (await web.slashCommands?.[command.id]?.(context)) ?? null
        } catch (error) {
          reportFailure(id, error)
          return null
        }
      },
    }),
  )
  const panels = (contributes.panels ?? []).map((panel) => ({
    id: `${id}:${panel.id}`,
    label: text(panel.title),
    icon: panel.icon,
  }))
  const always: Readable<boolean> = { get: () => true, subscribe: () => () => {} }
  const textActions: ReadonlyArray<FeatureAction> = (contributes.actions ?? []).map((action) => {
    const own = web.actions?.[action.id]
    const shown =
      own === undefined || typeof own === "function" || own.shown === undefined
        ? always
        : (guarded(id, () => own.shown?.(context)) ?? always)
    return {
      id: `${id}:${action.id}`,
      label: text(action.title),
      icon: action.icon ?? contributes.navigation?.[0]?.icon ?? "puzzle",
      on: action.on,
      shown,
      run: (target: ActionTarget) =>
        void guarded(id, () =>
          typeof own === "function" ? own(target, context) : own?.run(target, context),
        ),
    }
  })
  return {
    id: `component:${id}`,
    navigation,
    panels,
    textActions,
    items,
    notifications,
    menuEntries,
    commands,
    shortcuts: (contributes.shortcuts ?? []).map((entry) =>
      parseShortcut(
        entry.keys,
        run(() => web.commands?.[entry.command]?.(context)),
      ),
    ),
    slashCommands,
    docsSideViews: (contributes.sideViews ?? []).map((view) => ({
      id: `${id}:${view.id}`,
      label: text(view.title),
      icon: view.icon,
    })),
    projectViews: (contributes.projectViews ?? []).map((view) => ({
      id: `x/${id}/${view.id}`,
      label: text(view.title),
    })),
    taskMarks: (contributes.taskMarks ?? []).map((mark) => ({
      id: `${id}:${mark.id}`,
      marks: (taskIds) => guarded(id, () => web.taskMarks?.[mark.id]?.(context, taskIds)),
    })),
  }
}

/**
 * Its settings pages, listed under Components in Admin and in Settings: the workspace's always
 * (it is how a component is made to work), the person's own while `own` says so.
 */
export const settingsEntriesOf = (
  component: EnabledComponent,
  own: boolean,
): ReadonlyArray<FeatureNavEntry> => {
  const settings = component.contributes.settings
  const has = (scope: "workspace" | "user") =>
    settings?.[scope] !== undefined || settings?.panels?.includes(scope) === true
  const icon = component.contributes.navigation?.[0]?.icon ?? "puzzle"
  return [
    ...(has("workspace")
      ? [
          {
            id: `component:${component.id}:settings:workspace`,
            group: "admin-components" as const,
            label: () => component.name,
            icon,
            role: "admin" as const,
            path: `/admin/x/${component.id}`,
            places: ["sidebar", "palette"] as const,
          },
        ]
      : []),
    ...(own && has("user")
      ? [
          {
            id: `component:${component.id}:settings:user`,
            group: "account-components" as const,
            label: () => component.name,
            icon,
            path: `/settings/x/${component.id}`,
            places: ["sidebar", "palette"] as const,
          },
        ]
      : []),
  ]
}

/** A `Readable` of what `available` returned, or of `true` without it. */
const availabilityOf = (web: ComponentWeb, context: WebContext): Readable<Availability> => {
  const answer = web.available?.(context) ?? true
  if (typeof answer === "boolean" || answer === "settings")
    return { get: () => answer, subscribe: () => () => {} }
  return answer
}

interface Entry {
  component: EnabledComponent
  /** The package's web URL (it names the hash), so an update is another key. */
  readonly key: string
  readonly availability: Store<unknown>
  attempts: number
  /** Ends what this load started: registrations, subscriptions. */
  stop: () => void
  /** Set once the entry is dropped: a load still running for it then changes nothing. */
  dropped: boolean
  /** Takes away the rows held for its navigation while it loads. */
  reserved: (() => void) | undefined
  /** Stops waiting for the network to load it again. */
  waiting: (() => void) | undefined
}

export interface ComponentHost {
  /** Follows the list of enabled components. */
  readonly sync: (components: ReadonlyArray<EnabledComponent>) => void
  /** A component's state; stays readable after it is turned off, so an open page can say so. */
  readonly state: (componentId: string) => Readable<ComponentState>
  /** Every component's state that is not `off`, by id. */
  readonly states: Readable<ReadonlyMap<string, ComponentState>>
  /** Whether the list has arrived once: before, `off` means only "not known yet". */
  readonly listed: Readable<boolean>
  /** Loads a failed component again. */
  readonly retry: (componentId: string) => void
  /**
   * Adds an enabled component's stylesheet, before a place of it is drawn; it then follows the
   * component's updates. Settles at once for one not enabled.
   */
  readonly style: (componentId: string) => Promise<void>
  /** Drops everything (tests, signing out). */
  readonly dispose: () => void
}

const keyOf = (component: EnabledComponent) => component.web ?? `${component.id}:none`

export const createComponentHost = (deps: HostDeps): ComponentHost => {
  const entries = new Map<string, Entry>()
  /** Components a place has drawn: their stylesheet is in the page and follows an update. */
  const styled = new Set<string>()
  const stores = new Map<string, Store<ComponentState>>()
  const all = createStore<ReadonlyMap<string, ComponentState>>(new Map())
  const listed = createStore(false)
  const timeoutMs = deps.timeoutMs ?? 15_000

  const storeOf = (id: string) => {
    let store = stores.get(id)
    if (store === undefined) {
      store = createStore<ComponentState>({ status: "off", name: null })
      stores.set(id, store)
    }
    return store
  }
  const publishAll = () => {
    const next = new Map<string, ComponentState>()
    for (const [id, store] of stores) if (store.get().status !== "off") next.set(id, store.get())
    all.set(next)
  }
  const setState = (id: string, state: ComponentState) => {
    storeOf(id).set(state)
    publishAll()
  }

  const withTimeout = <A>(work: Promise<A>, message: string): Promise<A> => {
    const { promise, resolve, reject } = Promise.withResolvers<A>()
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs)
    work.then(resolve, reject).finally(() => clearTimeout(timer))
    return promise
  }

  const importWeb = async (entry: Entry, attempt: number): Promise<ComponentWeb> => {
    const url = entry.component.web
    if (url === null) return {}
    const seconds = timeoutMs / 1000
    await withTimeout(
      deps.publishRuntime(),
      t`The app's shared modules did not load within ${seconds} seconds.`,
    )
    const module: unknown = await withTimeout(
      deps.importModule(url, attempt),
      t`Its code did not load within ${seconds} seconds.`,
    )
    const web =
      typeof module === "object" && module !== null && "default" in module
        ? module.default
        : undefined
    if (typeof web !== "object" || web === null)
      throw new Error(t`Its web module does not default-export defineWeb({ … }).`)
    return web as ComponentWeb
  }

  const releaseReserved = (entry: Entry) => {
    entry.reserved?.()
    entry.reserved = undefined
  }

  const stopWaiting = (entry: Entry) => {
    entry.waiting?.()
    entry.waiting = undefined
  }

  /** Loads it again once the server can be reached. */
  const loadWhenOnline = (entry: Entry) => {
    stopWaiting(entry)
    entry.waiting = subscribeOnline(() => {
      if (isOnline()) load(entry)
    })
  }

  const load = (entry: Entry) => {
    const { component } = entry
    stopWaiting(entry)
    if (entry.reserved === undefined && (shownLastTime()?.has(component.id) ?? true))
      entry.reserved = registerFeatureEntries(navigationOf(component, deps.locale))
    setState(component.id, { status: "loading", component })
    const attempt = entry.attempts
    entry.attempts += 1
    importWeb(entry, attempt).then(
      (web) => {
        if (entry.dropped || entry.attempts !== attempt + 1) return
        start(entry, web)
      },
      (error: unknown) => {
        if (entry.dropped || entry.attempts !== attempt + 1) return
        console.error(`Component ${component.id} did not load`, error)
        // Offline, its code is only out of reach: its rows stay, and its page says so.
        if (isOnline()) releaseReserved(entry)
        else loadWhenOnline(entry)
        setState(component.id, { status: "failed", component, error: messageOf(error) })
      },
    )
  }

  /** Checks the module, then registers its places while it is available. */
  const start = (entry: Entry, web: ComponentWeb) => {
    const { component } = entry
    const fail = (error: unknown) => {
      entry.stop()
      releaseReserved(entry)
      setState(component.id, { status: "failed", component, error: messageOf(error) })
    }
    const mismatch = webMismatch(component.contributes, web)
    if (mismatch !== null) return fail(new Error(mismatch))
    let context: WebContext
    let available: Readable<Availability>
    try {
      context = deps.context(component, entry.availability)
      available = availabilityOf(web, context)
    } catch (error) {
      return fail(error)
    }
    let release: (() => void) | undefined
    let releaseSettings: (() => void) | undefined
    let listedOwn: boolean | undefined
    const apply = () => {
      let answer: Availability
      try {
        answer = available.get()
      } catch (error) {
        return fail(error)
      }
      const on = answer === true
      const own = answer !== false
      if (own !== listedOwn) {
        releaseSettings?.()
        listedOwn = own
        releaseSettings = registerWebFeature({
          id: `component:${component.id}:settings`,
          navigation: settingsEntriesOf(entry.component, own),
        })
      }
      if (on && release === undefined) {
        try {
          release = registerWebFeature(featureOf(entry.component, web, context, deps.locale))
        } catch (error) {
          return fail(error)
        }
      } else if (!on && release !== undefined) {
        release()
        release = undefined
      }
      // Its own entries are in (or it is not available): the held rows go.
      releaseReserved(entry)
      rememberShown(component.id, on)
      setState(component.id, {
        status: "ready",
        component: entry.component,
        web,
        context,
        available: on,
        ownSettings: own,
      })
    }
    const unsubscribe = available.subscribe(apply)
    entry.stop = () => {
      unsubscribe()
      release?.()
      release = undefined
      releaseSettings?.()
      releaseSettings = undefined
      listedOwn = undefined
    }
    apply()
  }

  const drop = (entry: Entry) => {
    entry.dropped = true
    stopWaiting(entry)
    entry.stop()
    releaseReserved(entry)
    deps.removeStyle(entry.component.id)
    entries.delete(entry.component.id)
  }

  return {
    sync: (components) => {
      const enabled = new Set(components.map((component) => component.id))
      for (const entry of entries.values()) {
        if (enabled.has(entry.component.id)) continue
        drop(entry)
        styled.delete(entry.component.id)
        setState(entry.component.id, { status: "off", name: entry.component.name })
      }
      for (const component of components) {
        const existing = entries.get(component.id)
        if (existing !== undefined && existing.key === keyOf(component)) {
          existing.component = component
          existing.availability.set(component.availability)
          continue
        }
        if (existing !== undefined) drop(existing)
        const entry: Entry = {
          component,
          key: keyOf(component),
          availability: createStore<unknown>(component.availability),
          attempts: 0,
          stop: () => {},
          dropped: false,
          reserved: undefined,
          waiting: undefined,
        }
        entries.set(component.id, entry)
        if (styled.has(component.id)) void deps.addStyle(component)
        load(entry)
      }
      listed.set(true)
    },
    state: storeOf,
    states: all,
    listed,
    retry: (componentId) => {
      const entry = entries.get(componentId)
      if (entry === undefined || storeOf(componentId).get().status !== "failed") return
      entry.stop()
      load(entry)
    },
    style: (componentId) => {
      const entry = entries.get(componentId)
      if (entry === undefined) return Promise.resolve()
      styled.add(componentId)
      return deps.addStyle(entry.component)
    },
    dispose: () => {
      styled.clear()
      for (const entry of entries.values()) {
        drop(entry)
        setState(entry.component.id, { status: "off", name: entry.component.name })
      }
    },
  }
}
