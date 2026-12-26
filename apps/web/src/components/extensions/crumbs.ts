// Lingui's global instance, the one the app activates (see `src/i18n.ts`).
import { i18n } from "@lingui/core"
import { knownComponents } from "@audit/web-core/extensions/known"
import { componentHref, localized, matchPage } from "@audit/web-core/extensions/text"
import type { Crumb } from "../shell/crumbs.ts"

/**
 * Breadcrumbs of a component's place: its name, then the page's manifest title below its first
 * page. `path` is `null` for its settings panels, which the layout above already names.
 */
export const componentCrumbs = (componentId: string, path: string | null): ReadonlyArray<Crumb> => {
  const component = knownComponents().find((candidate) => candidate.id === componentId)
  const name = component?.name ?? componentId
  if (path === null) return [{ label: name }]
  const match = matchPage(component?.contributes.pages ?? [], path)
  if (match === null || match.page.path === "/") return [{ label: name }]
  return [
    { label: name, to: componentHref(componentId, "/") },
    { label: localized(match.page.title, i18n.locale) },
  ]
}
