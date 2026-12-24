/**
 * Modules a component's web bundle takes from the app instead of bundling its own copy: React (one
 * React per page, or hooks break), TanStack Query (so a component can share the app's cache) and
 * the UI kit (so its dialogs, menus and buttons look and behave like the app's). The package
 * builder (`webExternals()`) replaces these imports with shims that read the app's copies from
 * `globalThis.__auditComponentRuntime`, and the app publishes exactly these modules there before it
 * loads a component; a test checks that both use this list.
 *
 * Plain data, imported by the web app too.
 */
/** Where the app publishes itself (`ComponentRuntime` in `./web.ts`) to component bundles. */
export const RUNTIME_KEY = "__auditComponentRuntime"

export const SHARED_MODULES = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "@tanstack/react-query",
  "@audit/ui/alert-dialog.tsx",
  "@audit/ui/avatar.tsx",
  "@audit/ui/badge.tsx",
  "@audit/ui/breadcrumb.tsx",
  "@audit/ui/button.tsx",
  "@audit/ui/card.tsx",
  "@audit/ui/checkbox.tsx",
  "@audit/ui/collapsible.tsx",
  "@audit/ui/context-menu.tsx",
  "@audit/ui/dialog.tsx",
  "@audit/ui/drawer.tsx",
  "@audit/ui/empty.tsx",
  "@audit/ui/field.tsx",
  "@audit/ui/input.tsx",
  "@audit/ui/item.tsx",
  "@audit/ui/kbd.tsx",
  "@audit/ui/label.tsx",
  "@audit/ui/menu.tsx",
  "@audit/ui/popover.tsx",
  "@audit/ui/preview-card.tsx",
  "@audit/ui/progress.tsx",
  "@audit/ui/scroll-area.tsx",
  "@audit/ui/segmented-control.tsx",
  "@audit/ui/select.tsx",
  "@audit/ui/sheet.tsx",
  "@audit/ui/skeleton.tsx",
  "@audit/ui/spinner.tsx",
  "@audit/ui/switch.tsx",
  "@audit/ui/table.tsx",
  "@audit/ui/tabs.tsx",
  "@audit/ui/textarea.tsx",
  "@audit/ui/toggle-group.tsx",
  "@audit/ui/tooltip.tsx",
] as const

export type SharedModule = (typeof SHARED_MODULES)[number]

/**
 * Imports that must come from the app when they are shared at all: a second copy of React or of
 * the kit in a bundle would break hooks and context. The builder refuses those not in the list
 * (`react-dom/client`, `react/jsx-dev-runtime`, a kit module the app does not share).
 */
export const APP_OWNED_IMPORT = /^(?:react|react-dom|@tanstack\/react-query|@audit\/ui)(?:\/.*)?$/

/** Tailwind prefix of a component's own utility classes (`x:flex`, `x:md:p-4`). */
export const COMPONENT_CLASS_PREFIX = "x"

/** The attribute on the element that wraps everything a component renders. */
export const COMPONENT_SCOPE_ATTRIBUTE = "data-audit-component"

/** The cascade layer of every component stylesheet; it comes after the app's own layers. */
export const COMPONENT_STYLE_LAYER = "audit-components"
