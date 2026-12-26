/**
 * What the app publishes to component bundles on `globalThis.__auditComponentRuntime`: its copies
 * of the shared modules (`SHARED_MODULES` in the SDK, the list the package builder shims), the
 * host hook and the page parts. Published once, the first time a component loads; the shared
 * modules load then too, in one chunk, so the app shell never carries them.
 */
import type { SharedModule } from "@audit/component-sdk/shared"
import { RUNTIME_KEY, type ComponentLayout, type ComponentRuntime } from "@audit/component-sdk/web"
import type { WebHost } from "@audit/component-sdk/web"

/**
 * Each shared module by import name, from the one chunk that holds them all. The record type makes
 * a module missing from `SHARED_MODULES`, or one it does not list, a type error.
 */
export const loadSharedModules = async (): Promise<Readonly<Record<SharedModule, object>>> => {
  // One code-split chunk, fetched only when the first component loads.
  const shared = await import("./shared-modules.ts")
  return {
    react: shared.react,
    "react/jsx-runtime": shared.reactJsxRuntime,
    "react-dom": shared.reactDom,
    "@tanstack/react-query": shared.tanstackReactQuery,
    "@audit/ui/alert-dialog.tsx": shared.uiAlertDialog,
    "@audit/ui/avatar.tsx": shared.uiAvatar,
    "@audit/ui/badge.tsx": shared.uiBadge,
    "@audit/ui/breadcrumb.tsx": shared.uiBreadcrumb,
    "@audit/ui/button.tsx": shared.uiButton,
    "@audit/ui/card.tsx": shared.uiCard,
    "@audit/ui/checkbox.tsx": shared.uiCheckbox,
    "@audit/ui/collapsible.tsx": shared.uiCollapsible,
    "@audit/ui/context-menu.tsx": shared.uiContextMenu,
    "@audit/ui/dialog.tsx": shared.uiDialog,
    "@audit/ui/drawer.tsx": shared.uiDrawer,
    "@audit/ui/empty.tsx": shared.uiEmpty,
    "@audit/ui/field.tsx": shared.uiField,
    "@audit/ui/input.tsx": shared.uiInput,
    "@audit/ui/item.tsx": shared.uiItem,
    "@audit/ui/kbd.tsx": shared.uiKbd,
    "@audit/ui/label.tsx": shared.uiLabel,
    "@audit/ui/menu.tsx": shared.uiMenu,
    "@audit/ui/popover.tsx": shared.uiPopover,
    "@audit/ui/preview-card.tsx": shared.uiPreviewCard,
    "@audit/ui/progress.tsx": shared.uiProgress,
    "@audit/ui/scroll-area.tsx": shared.uiScrollArea,
    "@audit/ui/segmented-control.tsx": shared.uiSegmentedControl,
    "@audit/ui/select.tsx": shared.uiSelect,
    "@audit/ui/sheet.tsx": shared.uiSheet,
    "@audit/ui/skeleton.tsx": shared.uiSkeleton,
    "@audit/ui/spinner.tsx": shared.uiSpinner,
    "@audit/ui/switch.tsx": shared.uiSwitch,
    "@audit/ui/table.tsx": shared.uiTable,
    "@audit/ui/tabs.tsx": shared.uiTabs,
    "@audit/ui/textarea.tsx": shared.uiTextarea,
    "@audit/ui/toggle-group.tsx": shared.uiToggleGroup,
    "@audit/ui/tooltip.tsx": shared.uiTooltip,
  }
}

/**
 * A module namespace as a plain object. A CommonJS package (React) gets its `module.exports` as
 * `default`, so `import React from "react"` works in a bundle as it does in the app.
 */
const asModule = (namespace: object): Readonly<Record<string, unknown>> => {
  const entries: Record<string, unknown> = { ...namespace }
  if (!("default" in entries)) return entries
  return { ...entries, default: entries.default ?? namespace }
}

let published: Promise<void> | undefined

/**
 * Loads the shared modules and publishes the runtime; later calls return the same promise. A
 * failed load (offline) is forgotten, so the next component load tries again.
 */
export const publishRuntime = (useHost: () => WebHost, layout: ComponentLayout): Promise<void> => {
  published ??= loadSharedModules().then(
    (shared) => {
      const modules = Object.fromEntries(
        Object.entries(shared).map(([spec, namespace]) => [spec, asModule(namespace)]),
      )
      const runtime: ComponentRuntime = { modules, useHost, layout }
      Object.defineProperty(globalThis, RUNTIME_KEY, { value: runtime, configurable: true })
    },
    (error: unknown) => {
      published = undefined
      throw error
    },
  )
  return published
}
