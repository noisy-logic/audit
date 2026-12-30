/**
 * The context a component's web code gets (`WebContext` of `@audit/component-sdk/web`), made from
 * the app's own parts: the API to the component's routes, sent as the app's own requests are (a
 * write outlives the page or keeps "Leave site?" up until it is done), the realtime
 * connection's component messages, the query cache, the theme on `<html>`, the toasts, the
 * reauthentication dialog and the item links. What only the interface can do (navigate, show its
 * confirm dialog) comes in `ContextDeps`.
 */
import type {
  ComponentApi,
  ItemReference,
  LinkCardData,
  LinkPreview,
  OfferedAction,
  Readable,
  WebContext,
  WebUser,
} from "@audit/component-sdk/web"
import { ComponentApiError } from "@audit/component-sdk/web"
import { ReauthAction } from "@audit/domain/auth/schema"
import type { EnabledComponent } from "@audit/domain/components/schema"
import type { ProjectId } from "@audit/domain/ids"
import type { QueryClient } from "@tanstack/query-core"
import { Schema } from "effect"
import { callApi } from "../api.ts"
import { placeNewDoc } from "../docs/new-docs.ts"
import { docHref } from "../entity-links.ts"
import { takePreloaded } from "../preload.ts"
import { withProof } from "../reauth.ts"
import { toast } from "../toast.ts"
import { sendRequest } from "../writes.ts"
import { openContext } from "./open-context.ts"
import { hidePanel, openPanel, showPanel, togglePanel } from "./panels.ts"
import { onComponentRealtime } from "./realtime.ts"
import { componentHref } from "./text.ts"

export interface ContextDeps {
  readonly queryClient: QueryClient
  readonly locale: () => string
  readonly timeZone: () => string
  readonly user: () => WebUser | null
  readonly navigate: (path: string, options?: { readonly replace?: boolean }) => void
  readonly confirm: WebContext["confirm"]
  readonly pickItem: WebContext["pickItem"]
  /** Draws a component's own slot over the page under the app's owner, with its context. */
  readonly overlay: (
    slot: Parameters<WebContext["overlay"]>[0],
    context: WebContext,
  ) => Promise<void>
  readonly richText: WebContext["richText"]
}

/** Texts from a component's catalogs: the exact locale, its language, any of that language, English. */
export const pickCatalog = <T>(
  catalogs: { readonly en: T } & Readonly<Record<string, T>>,
  locale: string,
): T => {
  const language = locale.split("-")[0] ?? locale
  const sameLanguage = Object.keys(catalogs).find((key) => key.split("-")[0] === language)
  return (
    catalogs[locale] ??
    catalogs[language] ??
    (sameLanguage === undefined ? undefined : catalogs[sameLanguage]) ??
    catalogs.en
  )
}

/** The theme `<html>` shows, followed as the app changes it. */
const themeStore: Readable<"light" | "dark"> = {
  get: () => (document.documentElement.classList.contains("dark") ? "dark" : "light"),
  subscribe: (listener) => {
    const observer = new MutationObserver(listener)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
    return () => observer.disconnect()
  },
}

const messageIn = (body: unknown): string | undefined =>
  typeof body === "object" && body !== null && "message" in body && typeof body.message === "string"
    ? body.message
    : undefined

/** The message of a failed answer: the server's `message` or `error.message`, else its status. */
const failureOf = async (response: Response): Promise<ComponentApiError> => {
  const text = await response.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {
    // Plain text: kept as it is.
  }
  const message =
    messageIn(body) ??
    messageIn(typeof body === "object" && body !== null && "error" in body ? body.error : null) ??
    `${response.status} ${response.statusText}`.trim()
  return new ComponentApiError(response.status, message, body)
}

const apiOf = (componentId: string): ComponentApi => {
  const url = (path: string) =>
    `/api/components/${componentId}${path.startsWith("/") ? path : `/${path}`}`
  // A read its page named ahead (`readAhead`) is answered with what is already on its way.
  const send = (path: string, init?: RequestInit) =>
    takePreloaded(new URL(url(path), location.origin), init) ??
    sendRequest(globalThis.fetch, url(path), { credentials: "same-origin", ...init })
  return {
    fetch: send,
    url,
    json: async <T>(
      method: string,
      path: string,
      body?: unknown,
      headers: Readonly<Record<string, string>> = {},
    ) => {
      const response = await send(path, {
        method,
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      if (!response.ok) throw await failureOf(response)
      if (response.status === 204) return undefined as T
      return (await response.json()) as T
    },
  }
}

/** A JSON answer of one of the app's routes; a failure as the component's API reports it. */
const readJson = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await globalThis.fetch(path, { credentials: "same-origin", ...init })
  if (!response.ok) throw await failureOf(response)
  return (await response.json()) as T
}

/**
 * Its own link providers through the app's links API: previews of addresses and a provider's
 * search, each only for keys of this component (`<id>:<link>:…`).
 */
const linksOf = (componentId: string): WebContext["links"] => {
  const own = (key: string) => key.startsWith(`${componentId}:`)
  return {
    preview: async (addresses) =>
      addresses.length === 0
        ? []
        : (
            await readJson<ReadonlyArray<LinkPreview>>("/api/links/preview", {
              method: "POST",
              headers: { accept: "application/json", "content-type": "application/json" },
              body: JSON.stringify({ addresses: addresses.slice(0, 20) }),
            })
          ).filter((preview) => own(preview.key)),
    search: async (link, query, limit) => {
      const params = new URLSearchParams({ component: componentId, link, q: query })
      if (limit !== undefined) params.set("limit", String(limit))
      return (
        await readJson<ReadonlyArray<{ url: string; key: string; card: LinkCardData }>>(
          `/api/links/search?${params}`,
          { headers: { accept: "application/json" } },
        )
      ).filter((result) => own(result.key))
    },
  }
}

/** Where an item opens: the reference's own page, never one the person may not see. */
export const itemHrefOf = (item: ItemReference): string | undefined =>
  item.restricted || item.deleted ? undefined : item.href

/** Its own panels, by the id its manifest gives them. */
const panelsOf = (componentId: string): WebContext["panels"] => {
  const full = (id: string) => `${componentId}:${id}`
  return {
    open: (id, data) => showPanel(full(id), data),
    close: (id) => hidePanel(full(id)),
    toggle: (id) => togglePanel(full(id)),
    isOpen: (id) => ({
      get: () => openPanel.get()?.id === full(id),
      subscribe: openPanel.subscribe,
    }),
  }
}

const NONE: ReadonlyArray<OfferedAction> = []

/**
 * `context.actionsFor`: none until its code, loaded with the first component that asks, is in;
 * those following the list hear of them then.
 */
const actionsFor: WebContext["actionsFor"] = (place, on) => {
  let offered: Readable<ReadonlyArray<OfferedAction>> | undefined
  const loaded = import("./offered-actions.ts").then((module) => {
    offered = module.offeredActions(place, on, () => openContext.get().project)
    return offered
  })
  return {
    get: () => offered?.get() ?? NONE,
    subscribe: (listener) => {
      if (offered !== undefined) return offered.subscribe(listener)
      let stop: (() => void) | undefined
      let following = true
      void loaded.then((list) => {
        if (!following) return
        stop = list.subscribe(listener)
        listener()
      })
      return () => {
        following = false
        stop?.()
      }
    },
  }
}

/** The context of `component`; `availability` is its server's answer, kept current by the host. */
export const createWebContext = (
  component: Pick<EnabledComponent, "id">,
  availability: Readable<unknown>,
  deps: ContextDeps,
): WebContext => {
  const context: WebContext = {
    componentId: component.id,
    get locale() {
      return deps.locale()
    },
    get timeZone() {
      return deps.timeZone()
    },
    get user() {
      return deps.user()
    },
    api: apiOf(component.id),
    onRealtime: (topic, handler) => onComponentRealtime(component.id, topic, handler),
    queryClient: deps.queryClient,
    messages: (catalogs) => (key) => {
      const texts = pickCatalog(catalogs, deps.locale())
      return texts[key] ?? catalogs.en[key]
    },
    theme: themeStore,
    token: (name) =>
      getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim(),
    toast: (options) =>
      toast({
        title: options.title,
        ...(options.description === undefined ? {} : { description: options.description }),
        ...(options.tone === undefined ? {} : { tone: options.tone }),
        ...(options.action === undefined ? {} : { action: options.action }),
      }),
    confirm: deps.confirm,
    href: (path) => componentHref(component.id, path),
    navigate: (path, options) => deps.navigate(componentHref(component.id, path), options),
    open: (target) => {
      const href = typeof target === "string" ? target : itemHrefOf(target)
      // Only the app's own paths: a component opens outside pages with a link of its own.
      if (href !== undefined && href.startsWith("/") && !href.startsWith("//")) deps.navigate(href)
    },
    itemHref: itemHrefOf,
    pickItem: deps.pickItem,
    overlay: (slot) => deps.overlay(slot, context),
    openDailyNote: async (date, options) => {
      const doc = await callApi((api) =>
        api.docs.openDaily({
          payload: {
            date,
            ...(options?.projectId === undefined
              ? {}
              : { projectId: options.projectId as ProjectId }),
          },
        }),
      )
      placeNewDoc(deps.queryClient, doc)
      deps.navigate(docHref(doc.id, null))
    },
    withProof: (action, request) => {
      if (!Schema.is(ReauthAction)(action))
        return Promise.reject(new Error(`${action} is not an action the server confirms`))
      return withProof(action, request)
    },
    availability,
    panels: panelsOf(component.id),
    openContext,
    actionsFor,
    richText: deps.richText,
    links: linksOf(component.id),
  }
  return context
}
