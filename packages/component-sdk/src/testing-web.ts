/**
 * Mounting a component's slot in a test, with a context the test controls: `mountSlot(slot,
 * props, { routes })` draws it into a fresh element in the document. `routes` answers the
 * component's API calls; toasts, navigations and realtime handlers are recorded, and `publish`
 * delivers a realtime message as the server would. The test needs a DOM (happy-dom).
 */
import { QueryClient } from "@tanstack/query-core"
import {
  resolveSlot,
  type ItemReference,
  type LinkCardData,
  type LinkView,
  type Mounted,
  type SlotSource,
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
  /** Delivers `data` on `topic` as the component's server would. */
  readonly publish: (topic: string, data: unknown) => void
  readonly setTheme: (theme: "light" | "dark") => void
  readonly setAvailability: (answer: unknown) => void
  /** Realtime handlers still subscribed: a slot that leaks one keeps it after `unmount`. */
  readonly listeners: () => number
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
  const handlers = new Map<string, Set<(data: unknown) => void>>()
  const theme = writable<"light" | "dark">("light")
  const availability = writable<unknown>(options.availability ?? null)
  const locale = options.locale ?? "en"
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
    openDailyNote: async (date, open) => {
      dailyNotes.push({ date, projectId: open?.projectId ?? null })
    },
    withProof: (_action, request) => request({ "reauth-proof": "test-proof" }),
    availability,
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
      view: (element, props) => {
        const text = document.createElement("p")
        text.textContent = plainText(props.value)
        element.append(text)
        return {
          update: (next) => (text.textContent = plainText(next.value)),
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
    publish: (topic, data) => {
      for (const handler of handlers.get(topic) ?? []) handler(data)
    },
    setTheme: theme.set,
    setAvailability: availability.set,
    listeners: () => [...handlers.values()].reduce((count, set) => count + set.size, 0),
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
