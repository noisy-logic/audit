import type { ProjectSummary } from "@audit/domain/projects/schema"

/** What the menu beside a crumb switches between. */
export type CrumbSwitcher =
  | { readonly kind: "project"; readonly projectKey: string }
  | { readonly kind: "doc"; readonly docId: string }
  | { readonly kind: "channel"; readonly channelId: string }

/**
 * One breadcrumb segment. Without `to` the segment is the current page and is not a link.
 * `switcher` adds a menu to switch to a sibling object; `collapsed` segments (deeper doc
 * ancestors) fold into one "…" menu.
 */
export interface Crumb {
  readonly label: string
  readonly to?: string
  readonly switcher?: CrumbSwitcher
  readonly collapsed?: boolean
}

/** Inputs a route's crumb function may use. `projects` is undefined until the list has loaded. */
export interface CrumbContext {
  readonly params: Readonly<Record<string, string>>
  readonly projects: ReadonlyArray<ProjectSummary> | undefined
}

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    /** Breadcrumbs contributed by this route. Return `undefined` to add none. */
    crumb?: (context: CrumbContext) => Crumb | ReadonlyArray<Crumb> | undefined
  }
}
