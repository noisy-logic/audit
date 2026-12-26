/**
 * Keeps the app in step with the enabled components, from inside the shell: their navigation
 * entries (pages, personal and workspace settings panels) with their badges, the list the editor's
 * plugins read, their stylesheets, and the portals their doc blocks render through. Everything
 * here follows `GET /api/components`, which reloads when a component is enabled or turned off.
 */
import { t } from "@lingui/core/macro"
import { useLingui } from "@lingui/react/macro"
import type { EnabledComponent } from "@audit/domain/components/schema"
import type { Me } from "@audit/domain/identity/schema"
import { useRouter } from "@tanstack/react-router"
import { useEffect } from "react"
import { setKnownComponents } from "@audit/web-core/extensions/known"
import { useEnabledComponents } from "../../lib/extensions/enabled.ts"
import { onComponentRealtime } from "@audit/web-core/extensions/realtime"
import { componentHref, localized } from "@audit/web-core/extensions/text"
import { type LiveBadge, registerNavigationEntry } from "@audit/web-core/navigation"
import { DocBlockPortals } from "./doc-block-portals.tsx"
import { hostFor, setHostInputs } from "./host-context.tsx"
import { dropStyles, loadComponentWeb } from "./loader.ts"

/** A count that starts at 0 and is set once the component's module has loaded. */
const liveCount = (): LiveBadge & { set: (count: number) => void } => {
  let value = 0
  const listeners = new Set<() => void>()
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    count: () => value,
    label: (count) => t`${count} new`,
    set: (count) => {
      if (count === value) return
      value = count
      for (const listener of listeners) listener()
    },
  }
}

/** After the page has settled, so the badges never compete with the first route. */
const whenIdle = (run: () => void): (() => void) => {
  if ("requestIdleCallback" in window) {
    const handle = window.requestIdleCallback(run, { timeout: 5000 })
    return () => window.cancelIdleCallback(handle)
  }
  const timer = setTimeout(run, 2000)
  return () => clearTimeout(timer)
}

const useComponentEntries = (component: EnabledComponent, locale: string) => {
  useEffect(() => {
    const { id, contributes } = component
    const badge = liveCount()
    const undo: Array<() => void> = []
    for (const entry of contributes.navigation ?? []) {
      undo.push(
        registerNavigationEntry({
          id: `${id}:${entry.page}`,
          label: localized(entry.label, locale),
          icon: entry.icon,
          path: componentHref(id, entry.page),
          badge,
        }),
      )
    }
    const settings = contributes.settings ?? []
    if (settings.includes("user")) {
      undo.push(
        registerNavigationEntry({
          id: `${id}:settings`,
          label: component.name,
          icon: "puzzle",
          path: `/settings/x/${id}`,
          view: "settings",
        }),
      )
    }
    if (settings.includes("workspace")) {
      undo.push(
        registerNavigationEntry({
          id: `${id}:workspace-settings`,
          label: component.name,
          icon: "puzzle",
          path: `/admin/x/${id}`,
          view: "admin",
        }),
      )
    }
    // Only a component with navigation can show a badge; its module loads once the page is idle.
    if ((contributes.navigation ?? []).length > 0 && component.web !== null) {
      let stopped = false
      undo.push(() => {
        stopped = true
      })
      undo.push(
        whenIdle(() => {
          void loadComponentWeb(component).then(
            (web) => {
              if (stopped || web.badge === undefined) return
              const source = web.badge
              const host = hostFor(id)
              if (host === null) return
              const refresh = () => {
                source.count(host).then(
                  (count) => {
                    if (!stopped) badge.set(Number.isFinite(count) ? Math.max(0, count) : 0)
                  },
                  (error: unknown) => console.error(`Component ${id}: its badge failed`, error),
                )
              }
              refresh()
              undo.push(onComponentRealtime(id, source.topic, refresh))
            },
            // The failure shows where the component renders; the badge just stays empty.
            () => undefined,
          )
        }),
      )
    }
    return () => {
      for (const done of undo) done()
    }
  }, [component, locale])
}

function ComponentEntries({
  component,
  locale,
}: {
  readonly component: EnabledComponent
  readonly locale: string
}) {
  useComponentEntries(component, locale)
  return null
}

export default function ComponentBridge({ me }: { readonly me: Me }) {
  const { i18n } = useLingui()
  const components = useEnabledComponents()
  const router = useRouter()
  // Set before the entries below run their effects (parents' effects run last, so in render).
  setHostInputs({
    me,
    locale: i18n.locale,
    navigate: (to, replace) => (replace ? router.history.replace(to) : router.history.push(to)),
  })
  useEffect(() => {
    setKnownComponents(components)
    dropStyles(components)
  }, [components])
  return (
    <>
      {components.map((component) => (
        <ComponentEntries
          key={component.web ?? component.id}
          component={component}
          locale={i18n.locale}
        />
      ))}
      <DocBlockPortals />
    </>
  )
}
