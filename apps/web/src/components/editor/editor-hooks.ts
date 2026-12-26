import { useQueryClient } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import { useLayoutEffect, useMemo, useRef, useState } from "react"
import type { JsonNode } from "@audit/editor/json"
import { LinkNavigation } from "@audit/web-core/editor/link-navigation"
import { measurePopup, type PopupPlacement } from "@audit/web-core/editor/popup-position"
import { copyMarkdown, RestrictedClipboard } from "@audit/web-core/editor/restricted-clipboard"

/** `LinkNavigation` bound to the app router, for editors rendered inside it. */
export const useLinkNavigation = () => {
  const router = useRouter()
  return useMemo(
    () => LinkNavigation.configure({ navigate: (path) => void router.navigate({ href: path }) }),
    [router],
  )
}

/** `RestrictedClipboard` for an editor in this tree. */
export const useRestrictedClipboard = () => {
  const queryClient = useQueryClient()
  return useMemo(() => RestrictedClipboard.configure({ queryClient }), [queryClient])
}

/** Copy as Markdown (`copyMarkdown`) with this tree's query client. */
export const useCopyMarkdown = () => {
  const queryClient = useQueryClient()
  return (doc: JsonNode): Promise<void> => copyMarkdown(queryClient, doc)
}

/** Keeps a caret popup on screen (`measurePopup`) after each change of the anchor or row count. */
export const usePopupPlacement = (anchor: DOMRect | null, rowCount: number) => {
  const ref = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<PopupPlacement | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (anchor === null || element === null) {
      setPlacement(null)
      return
    }
    const next = measurePopup(anchor, element)
    setPlacement((prev) =>
      prev !== null &&
      prev.top === next.top &&
      prev.left === next.left &&
      prev.maxHeight === next.maxHeight
        ? prev
        : next,
    )
  }, [anchor, rowCount])
  return { ref, placement }
}
