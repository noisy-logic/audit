/**
 * The `WebHost` a component gets from `useHost()`: its own routes, pages and realtime topics, in
 * the reader's locale and time zone, with the app's toasts and router.
 */
import { t } from "@lingui/core/macro"
import type { WebHost } from "@audit/component-sdk/web"
import type { Me } from "@audit/domain/identity/schema"
import { createContext, use } from "react"
import { toast } from "sonner"
import { onComponentRealtime } from "@audit/web-core/extensions/realtime"
import { componentHref } from "@audit/web-core/extensions/text"

const HostContext = createContext<WebHost | null>(null)

export const HostProvider = HostContext.Provider

/** Published to component bundles as `useHost`. */
export const useHost = (): WebHost => {
  const host = use(HostContext)
  if (host === null) {
    throw new Error(t`useHost() works only inside a component's page, panel or block.`)
  }
  return host
}

/** A path a component passes: absolute inside its own space, never another origin. */
const ownPath = (path: string): string => {
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new Error(t`A component path starts with a single "/": ${path}`)
  }
  return path
}

export interface HostInputs {
  readonly componentId: string
  readonly me: Me
  readonly locale: string
  readonly navigate: (to: string, replace: boolean) => void
}

let shared: Omit<HostInputs, "componentId"> | null = null

/** The signed-in person, locale and router, set by `ComponentBridge` for code outside React. */
export const setHostInputs = (inputs: Omit<HostInputs, "componentId"> | null): void => {
  shared = inputs
}

/** A host for a component's slash command; `null` before the shell has mounted. */
export const hostFor = (componentId: string): WebHost | null =>
  shared === null ? null : createHost({ componentId, ...shared })

export const createHost = ({ componentId, me, locale, navigate }: HostInputs): WebHost => {
  const apiUrl = (path: string) => `/api/components/${componentId}${ownPath(path)}`
  const href = (path: string) => componentHref(componentId, ownPath(path))
  return {
    id: componentId,
    locale,
    timezone: me.timezone,
    user: { id: me.userId, name: me.displayName, role: me.role },
    fetch: (path, init) => fetch(apiUrl(path), { ...init, credentials: "same-origin" }),
    apiUrl,
    href,
    navigate: (path, options) => navigate(href(path), options?.replace === true),
    toast: {
      success: (message, action) => {
        toast.success(
          message,
          action === undefined
            ? undefined
            : { action: { label: action.label, onClick: action.run } },
        )
      },
      error: (message) => {
        toast.error(message)
      },
    },
    onRealtime: (topic, handler) => onComponentRealtime(componentId, topic, handler),
  }
}
