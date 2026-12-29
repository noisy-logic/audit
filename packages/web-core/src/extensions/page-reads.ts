/**
 * The first reads of a component's page, started with the page's code instead of after it: those
 * its manifest names (`contributes.pages[].reads`) and those its web module names from the page's
 * address (`ComponentWeb.reads`). Each goes out once and is taken by the page's own request of
 * the same URL (`readAhead` in `preload.ts`).
 */
import type { ComponentWeb, PageAddress, WebContext } from "@audit/component-sdk/web"
import { readAhead } from "../preload.ts"

/** The manifest's reads of a page, each `:name` filled with the page's parameter of that name. */
export const manifestReads = (
  page: { readonly reads?: ReadonlyArray<string> },
  params: Readonly<Record<string, string>>,
): ReadonlyArray<string> =>
  (page.reads ?? []).map((path) =>
    path.replace(/:(\w+)/g, (whole, name: string) => {
      const value = params[name]
      return value === undefined ? whole : encodeURIComponent(value)
    }),
  )

/**
 * The reads `web` names for its page at `pagePath`; none when it names none, or when naming them
 * fails (the page then reads for itself, as without them).
 */
export const moduleReads = (
  web: ComponentWeb,
  pagePath: string,
  address: PageAddress,
  context: WebContext,
): ReadonlyArray<string> => {
  const named = web.reads?.[pagePath]
  if (named === undefined) return []
  try {
    return named(address, context)
  } catch {
    return []
  }
}

/** Starts each of `paths`, below the component's API. */
export const readPageAhead = (componentId: string, paths: ReadonlyArray<string>): void => {
  for (const path of paths) readAhead(`/api/components/${componentId}${path}`)
}
