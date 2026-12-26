import { useEffect, useId } from "react"

/**
 * Listbox semantics for a suggestion popup (`@`, `[[`, `/`) opened from an editor that keeps focus:
 * while the list shows, the focused editor says it controls it and names the active option, so a
 * screen reader announces the suggestions and each one the arrow keys reach.
 */
export const useSuggestionListbox = (open: boolean, active: number | null) => {
  const listId = useId()
  const optionId = (index: number) => `${listId}-option-${index}`
  const activeId = active === null ? null : optionId(active)
  useEffect(() => {
    if (!open) return
    const owner = document.activeElement
    if (!(owner instanceof HTMLElement) || !owner.isContentEditable) return
    owner.setAttribute("aria-haspopup", "listbox")
    owner.setAttribute("aria-autocomplete", "list")
    owner.setAttribute("aria-expanded", "true")
    owner.setAttribute("aria-controls", listId)
    if (activeId === null) owner.removeAttribute("aria-activedescendant")
    else owner.setAttribute("aria-activedescendant", activeId)
    return () => {
      for (const name of [
        "aria-haspopup",
        "aria-autocomplete",
        "aria-expanded",
        "aria-controls",
        "aria-activedescendant",
      ]) {
        owner.removeAttribute(name)
      }
    }
  }, [open, listId, activeId])
  return { listId, optionId }
}
