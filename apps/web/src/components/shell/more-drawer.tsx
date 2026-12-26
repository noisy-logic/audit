import { useLingui } from "@lingui/react/macro"
import { useRouterState } from "@tanstack/react-router"
import type { Me } from "@audit/domain/identity/schema"
import { Button } from "@audit/ui/button.tsx"
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@audit/ui/drawer.tsx"
import { X } from "lucide-react"
import { useCallback, useEffect, useRef } from "react"
import { SidebarBody } from "./app-sidebar.tsx"
import { sidebarViewFor } from "@audit/web-core/navigation"

/**
 * The phone sidebar: the same views as the desktop column in a full-height drawer, opened by the
 * tab bar's More. It opens on the view of the current page. Following a link closes it, unless
 * the link only switched the view (into a project, admin, settings or back), so the new view's
 * items stay in reach.
 */
export default function MoreDrawer({
  me,
  open,
  onOpenChange,
}: {
  readonly me: Me
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}) {
  const { t } = useLingui()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const last = useRef(pathname)

  useEffect(() => {
    const previous = last.current
    last.current = pathname
    if (previous !== pathname && sidebarViewFor(previous) === sidebarViewFor(pathname)) {
      onOpenChange(false)
    }
  }, [pathname, onOpenChange])

  // A link to the page already shown navigates nowhere; close so the page is visible. Delegated
  // from the container: Enter on a link fires the same click.
  const closeOnCurrentLink = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) return
      const onClick = (event: MouseEvent) => {
        const link = event.target instanceof Element ? event.target.closest("a") : null
        if (link?.getAttribute("aria-current") === "page") onOpenChange(false)
      }
      node.addEventListener("click", onClick)
      return () => node.removeEventListener("click", onClick)
    },
    [onOpenChange],
  )

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="h-dvh max-h-dvh overflow-hidden rounded-none bg-canvas [&>*:last-child]:flex-1">
        <div className="flex items-center justify-between gap-2 px-3 pt-1">
          <DrawerTitle className="text-base">{t`Navigation`}</DrawerTitle>
          <DrawerDescription className="sr-only">{t`Places in the workspace`}</DrawerDescription>
          <DrawerClose
            render={<Button variant="ghost" size="icon" aria-label={t`Close navigation`} />}
          >
            <X aria-hidden="true" />
          </DrawerClose>
        </div>
        <div
          data-sidebar=""
          className="group/sidebar flex min-h-0 flex-1 flex-col bg-canvas text-fg"
          ref={closeOnCurrentLink}
        >
          <SidebarBody me={me} />
        </div>
      </DrawerContent>
    </Drawer>
  )
}
