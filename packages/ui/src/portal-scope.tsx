import { createContext, use, type ReactNode } from "react"

type Attributes = Readonly<Record<string, string>>

const PortalAttributes = createContext<Attributes | undefined>(undefined)

/**
 * Attributes every popup of the kit below puts on its portal element (dialogs, sheets, drawers,
 * menus, popovers, selects, tooltips). A popup renders at the end of `<body>`, outside the element
 * it was opened from; an installed component's styles, scoped to its own element, reach its popups
 * through this.
 */
export function PortalScope({
  attributes,
  children,
}: {
  readonly attributes: Attributes
  readonly children: ReactNode
}) {
  return <PortalAttributes value={attributes}>{children}</PortalAttributes>
}

/** The attributes for a popup's portal element; none outside a `PortalScope`. */
export const usePortalAttributes = (): Attributes | undefined => use(PortalAttributes)
