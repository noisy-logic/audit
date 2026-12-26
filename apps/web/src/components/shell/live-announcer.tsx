import { useRouterState } from "@tanstack/react-router"
import { useEffect, useRef } from "react"
import { announce } from "@audit/web-core/announce"
import { useAnnouncement } from "../../lib/announce.ts"
import { useCrumbs } from "./breadcrumbs.tsx"
import { usePageTitleOverride } from "./page-title.ts"

/**
 * The shell's one polite live region. `announce()` writes into it; the text sits in a child keyed
 * by the announcement, so the same words said twice are read twice.
 */
export function LiveAnnouncer() {
  const { text, id } = useAnnouncement()
  return (
    <output aria-live="polite" aria-atomic="true" className="sr-only">
      <span key={id}>{text}</span>
    </output>
  )
}

/**
 * Names the tab after the page, `<page> · <workspace>`, from the breadcrumbs, and announces the
 * page after a navigation (not on the first load, where the screen reader reads the title).
 */
export function RouteTitle({ workspace }: { readonly workspace: string }) {
  const crumbs = useCrumbs()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const announced = useRef<string | null>(null)
  const page = usePageTitleOverride() ?? crumbs?.at(-1)?.label
  const title = page === undefined || page === "…" ? workspace : `${page} · ${workspace}`

  useEffect(() => {
    document.title = title
  }, [title])

  useEffect(() => {
    if (page === undefined || page === "…") return
    const previous = announced.current
    announced.current = pathname
    if (previous !== null && previous !== pathname) announce(title)
    // Only a new path announces; the title settling (a doc name loading) does not repeat it.
  }, [pathname, page, title])

  return null
}
