/**
 * Mounting a component's slot in a test, with a context the test controls: `mountSlot(slot,
 * props, { routes })` draws it into a fresh element in the document. `routes` answers the
 * component's API calls; toasts, navigations and realtime handlers are recorded, and `publish`
 * delivers a realtime message as the server would. The test needs a DOM (happy-dom).
 */
import { QueryClient } from "@tanstack/query-core"
import {
  resolveSlot,
  type ActionOn,
  type ActionPlace,
  type ActionTarget,
  type ComponentWeb,
  type ItemReference,
  type LinkCardData,
  type LinkView,
  type Mounted,
  type OfferedAction,
  type OpenContext,
  type OpenItem,
  type OverlayProps,
  type PickedItem,
  type PickItemOptions,
  type SlotSource,
  type TextField,
  type TextOffer,
  type ToastOptions,
  type WebContext,
  type WebUser,
  writable,
} from "./web.ts"

/** Answers one API call of the component: a `Response`, or a value sent as JSON. */
export type TestRoute = (request: {
  readonly method: string
  readonly path: string
  readonly body: unknown
  readonly headers: Readonly<Record<string, string>>
}) => unknown

export interface TestContextOptions {
  readonly componentId?: string
  readonly locale?: string
  readonly timeZone?: string
  readonly user?: WebUser | null
  readonly routes?: TestRoute
  /** What `confirm` answers. */
  readonly confirm?: boolean
  /** What the person picks in `pickItem`'s dialog; left out, they close it (`null`). */
  readonly pick?: (options: PickItemOptions) => PickedItem | null
  /** What its server's availability said. */
  readonly availability?: unknown
  /** What `links.preview` answers for an address; left out, the address is not its own. */
  readonly links?: (url: string) => LinkView | undefined
  /** What `links.search` answers. */
  readonly linkSearch?: (
    link: string,
    query: string,
  ) => ReadonlyArray<{ readonly url: string; readonly key: string; readonly card: LinkCardData }>
}

export interface TestContext {
  readonly context: WebContext
  readonly toasts: Array<ToastOptions>
  /** Paths `navigate` and `open` went to. */
  readonly visited: Array<string>
  /** The daily notes `openDailyNote` opened, in order. */
  readonly dailyNotes: Array<{ readonly date: string; readonly projectId: string | null }>
  /** Every `pickItem` asked, in order. */
  readonly picks: Array<PickItemOptions>
  /** Delivers `data` on `topic` as the component's server would. */
  readonly publish: (topic: string, data: unknown) => void
  readonly setTheme: (theme: "light" | "dark") => void
  readonly setAvailability: (answer: unknown) => void
  /** Realtime handlers still subscribed: a slot that leaks one keeps it after `unmount`. */
  readonly listeners: () => number
  /** Every `panels.open` (and `toggle` that opened), in order, by its own panel id. */
  readonly panelsOpened: Array<{ readonly id: string; readonly data: unknown }>
  /** Its panel open now, by its own id. */
  readonly openPanel: () => string | null
  readonly setOpenContext: (open: Partial<OpenContext>) => void
  /** Sets what `actionsFor(place)` lists: the actions the app has there, every component's. */
  readonly setOffered: (place: ActionPlace, actions: ReadonlyArray<OfferedAction>) => void
  /** Every `actionsFor` call, in order: where the component drew actions, and on what. */
  readonly actionsAsked: Array<{ readonly place: ActionPlace; readonly on: ActionOn }>
}

/** A text field held in memory, for an action's target: what it was given is in `text`. */
export interface TestTextField extends TextField {
  /** The field's text now. */
  readonly current: () => string
  /** Every change, in order, to check what an action gave back. */
  readonly changes: Array<{ readonly kind: "insert" | "replace"; readonly markdown: string }>
  /** Every `offer`, in order: call its `result` to see the text it makes. */
  readonly offers: Array<TextOffer>
}

/** A field with `text`, `selected` its selected part (all of it when left out). */
export const testTextField = (
  text: string,
  options: {
    readonly selected?: string
    readonly in?: TextField["in"]
    readonly item?: OpenItem | null
  } = {},
): TestTextField => {
  let current = text
  let selected = options.selected ?? ""
  const changes: Array<{ readonly kind: "insert" | "replace"; readonly markdown: string }> = []
  const offers: Array<TextOffer> = []
  return {
    in: options.in ?? "doc",
    item: options.item ?? null,
    selection: () => selected,
    text: () => current,
    current: () => current,
    changes,
    offers,
    offer: (offer) => {
      offers.push(offer)
      return true
    },
    insert: (markdown) => {
      changes.push({ kind: "insert", markdown })
      const at = selected === "" ? current.length : current.indexOf(selected) + selected.length
      current = current.slice(0, at) + markdown + current.slice(at)
      return true
    },
    replace: (markdown) => {
      changes.push({ kind: "replace", markdown })
      current = selected === "" ? markdown : current.replace(selected, markdown)
      selected = ""
      return true
    },
  }
}

/** Runs action `id` of a web module on `target`, as the app does when the person picks it. */
export const runAction = async (
  web: ComponentWeb,
  id: string,
  target: Partial<ActionTarget> & Pick<ActionTarget, "place">,
  options: TestContextOptions = {},
): Promise<TestContext> => {
  const test = createTestContext(options)
  const action = web.actions?.[id]
  if (action === undefined) throw new Error(`The web module has no action ${id}`)
  const full: ActionTarget = { item: null, project: null, field: null, ...target }
  await (typeof action === "function" ? action(full, test.context) : action.run(full, test.context))
  return test
}

const lookup = <K extends string>(
  catalogs: Readonly<Record<string, Readonly<Record<K, string>>>> & {
    readonly en: Readonly<Record<K, string>>
  },
  locale: string,
) => catalogs[locale] ?? catalogs[locale.split("-")[0] ?? locale] ?? catalogs.en

/** The text of every `text` node in a rich text value, in order. */
const plainText = (value: unknown): string => {
  if (typeof value !== "object" || value === null) return ""
  const node = value as { readonly text?: unknown; readonly content?: ReadonlyArray<unknown> }
  if (typeof node.text === "string") return node.text
  return (node.content ?? []).map(plainText).join("")
}

const richDocOf = (text: string) =>
  text === ""
    ? null
    : { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }

/** A context like the app's, held in memory. */
export const createTestContext = (options: TestContextOptions = {}): TestContext => {
  const componentId = options.componentId ?? "test"
  const toasts: Array<ToastOptions> = []
  const visited: Array<string> = []
  const dailyNotes: Array<{ readonly date: string; readonly projectId: string | null }> = []
  const picks: Array<PickItemOptions> = []
  const handlers = new Map<string, Set<(data: unknown) => void>>()
  const theme = writable<"light" | "dark">("light")
  const availability = writable<unknown>(options.availability ?? null)
  const locale = options.locale ?? "en"
  const panelsOpened: Array<{ readonly id: string; readonly data: unknown }> = []
  const openPanel = writable<string | null>(null)
  const openContext = writable<OpenContext>({
    path: "/",
    project: null,
    item: null,
    selection: [],
    field: null,
  })
  const offered = writable<Partial<Record<ActionPlace, ReadonlyArray<OfferedAction>>>>({})
  const actionsAsked: Array<{ readonly place: ActionPlace; readonly on: ActionOn }> = []
  const showPanel = (id: string, data?: unknown) => {
    panelsOpened.push({ id, data })
    openPanel.set(id)
  }
  const answer = async (
    method: string,
    path: string,
    body: unknown,
    headers: Readonly<Record<string, string>>,
  ): Promise<Response> => {
    const result = await options.routes?.({ method, path, body, headers })
    if (result instanceof Response) return result
    if (result === undefined) return new Response(null, { status: 404 })
    return Response.json(result)
  }
  const pageHref = (path: string) => `/x/${componentId}${path === "/" ? "" : path}`
  const itemHref = (item: ItemReference) =>
    item.restricted || item.deleted ? undefined : item.href
  const context: WebContext = {
    componentId,
    locale,
    timeZone: options.timeZone ?? "UTC",
    user:
      options.user === undefined
        ? { id: "user-1", name: "Test Person", role: "member" }
        : options.user,
    api: {
      fetch: async (path, init) => {
        const text = typeof init?.body === "string" ? init.body : undefined
        return answer(
          init?.method ?? "GET",
          path,
          text === undefined ? undefined : JSON.parse(text),
          Object.fromEntries(new Headers(init?.headers).entries()),
        )
      },
      json: async <T>(
        method: string,
        path: string,
        body?: unknown,
        headers: Readonly<Record<string, string>> = {},
      ) => {
        const response = await answer(method, path, body, headers)
        if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}`)
        return (await response.json()) as T
      },
      url: (path) => `/api/components/${componentId}${path}`,
    },
    onRealtime: (topic, handler) => {
      const set = handlers.get(topic) ?? new Set()
      set.add(handler)
      handlers.set(topic, set)
      return () => {
        set.delete(handler)
      }
    },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    messages: (catalogs) => {
      const texts = lookup(catalogs, locale)
      return (key) => texts[key] ?? catalogs.en[key]
    },
    theme,
    token: () => "",
    toast: (toast) => {
      toasts.push(toast)
    },
    confirm: async () => options.confirm ?? true,
    href: pageHref,
    navigate: (path) => {
      visited.push(pageHref(path))
    },
    open: (target) => {
      const href = typeof target === "string" ? target : itemHref(target)
      if (href !== undefined) visited.push(href)
    },
    itemHref,
    pickItem: async (asked) => {
      picks.push(asked)
      return options.pick?.(asked) ?? null
    },
    // Drawn into an element of its own at the end of the document, gone once it calls `close`.
    overlay: async (source) => {
      const slot = await resolveSlot(source)
      const element = document.createElement("div")
      document.body.append(element)
      const { promise, resolve } = Promise.withResolvers<void>()
      let mounted: Mounted<OverlayProps> | undefined
      const close = () =>
        queueMicrotask(() => {
          mounted?.unmount()
          element.remove()
          resolve()
        })
      mounted = slot(element, { close }, context)
      return promise
    },
    openDailyNote: async (date, open) => {
      dailyNotes.push({ date, projectId: open?.projectId ?? null })
    },
    withProof: (_action, request) => request({ "reauth-proof": "test-proof" }),
    availability,
    panels: {
      open: showPanel,
      close: (id) => {
        if (openPanel.get() === id) openPanel.set(null)
      },
      toggle: (id) => (openPanel.get() === id ? openPanel.set(null) : showPanel(id)),
      isOpen: (id) => ({
        get: () => openPanel.get() === id,
        subscribe: openPanel.subscribe,
      }),
    },
    openContext,
    actionsFor: (place, on) => {
      actionsAsked.push({ place, on })
      return { get: () => offered.get()[place] ?? [], subscribe: offered.subscribe }
    },
    links: {
      preview: async (addresses) =>
        addresses.flatMap((url) => {
          const view = options.links?.(url)
          return view === undefined ? [] : [{ url, key: `${componentId}:link:${url}`, view }]
        }),
      search: async (link, query) => options.linkSearch?.(link, query) ?? [],
    },
    richText: {
      // A plain text area and a paragraph stand in for the app's editor: the text's first
      // paragraph, as `{ type: "doc" }` JSON in and out.
      edit: (element, props) => {
        const area = document.createElement("textarea")
        area.setAttribute("aria-label", props.label)
        let onChange = props.onChange
        const show = (value: unknown) => (area.value = plainText(value))
        show(props.value)
        area.addEventListener("input", () => onChange(richDocOf(area.value)))
        element.append(area)
        return {
          update: (next) => {
            onChange = next.onChange
            show(next.value)
          },
          unmount: () => area.remove(),
        }
      },
      // Markdown is shown as it is.
      view: (element, props) => {
        const text = document.createElement("p")
        const show = (next: typeof props) =>
          (text.textContent = next.markdown ?? plainText(next.value))
        show(props)
        element.append(text)
        return {
          update: show,
          unmount: () => text.remove(),
        }
      },
    },
  }
  return {
    context,
    toasts,
    visited,
    dailyNotes,
    picks,
    publish: (topic, data) => {
      for (const handler of handlers.get(topic) ?? []) handler(data)
    },
    setTheme: theme.set,
    setAvailability: availability.set,
    listeners: () => [...handlers.values()].reduce((count, set) => count + set.size, 0),
    panelsOpened,
    openPanel: openPanel.get,
    setOpenContext: (open) => openContext.set({ ...openContext.get(), ...open }),
    setOffered: (place, actions) => offered.set({ ...offered.get(), [place]: actions }),
    actionsAsked,
  }
}

export interface MountedSlot<P> extends TestContext {
  readonly element: HTMLElement
  readonly update: (props: P) => void
  /** Unmounts and removes the element. */
  readonly unmount: () => void
}

/** Mounts `slot` into a new element in the document, as the host would. */
export const mountSlot = async <P>(
  source: SlotSource<P>,
  props: P,
  options: TestContextOptions = {},
): Promise<MountedSlot<P>> => {
  const test = createTestContext(options)
  const slot = await resolveSlot(source)
  const element = document.createElement("div")
  document.body.append(element)
  let mounted: Mounted<P> = slot(element, props, test.context)
  return {
    ...test,
    element,
    update: (next) => {
      if (mounted.update !== undefined) mounted.update(next)
      else {
        mounted.unmount()
        mounted = slot(element, next, test.context)
      }
    },
    unmount: () => {
      mounted.unmount()
      element.remove()
    },
  }
}
