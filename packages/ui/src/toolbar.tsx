import { useEffect, useRef, type ComponentProps, type KeyboardEvent } from "react"

/** What counts as a toolbar item: anything a reader can operate. */
const ITEM =
  'button:not(:disabled), a[href], select:not(:disabled), input:not(:disabled):not([type="hidden"]), [role="button"]:not([aria-disabled="true"]), [role="checkbox"], [role="switch"], [role="radio"]'

/** Keys that stay with a text field inside the toolbar instead of moving between items. */
const typing = (element: Element) =>
  element instanceof HTMLTextAreaElement ||
  (element instanceof HTMLInputElement &&
    !["checkbox", "radio", "button"].includes(element.type)) ||
  (element instanceof HTMLElement && element.isContentEditable)

/** The toolbar's items in order, without those not drawn. */
const itemsOf = (root: HTMLElement | null) =>
  [...(root?.querySelectorAll<HTMLElement>(ITEM) ?? [])].filter(
    (item) => item.getClientRects().length > 0,
  )

export interface ToolbarProps extends ComponentProps<"div"> {
  readonly orientation?: "horizontal" | "vertical"
}

/**
 * A `toolbar` that is one tab stop (WAI-ARIA toolbar pattern): Tab enters on the item used last,
 * the arrow keys move between items and wrap, Home and End jump to the ends. Works with any
 * items (buttons, menu and popover triggers, links), so callers keep their own components; items
 * that are hidden (`display: none` at some widths) or disabled are skipped.
 */
export function Toolbar({ orientation = "horizontal", ref, onKeyDown, ...props }: ToolbarProps) {
  const root = useRef<HTMLDivElement | null>(null)
  const current = useRef<HTMLElement | null>(null)

  // Gives every item but one `tabindex="-1"`; reruns as items come, go or change their state.
  useEffect(() => {
    const element = root.current
    if (element === null) return
    const apply = () => {
      const all = itemsOf(root.current)
      const active = document.activeElement
      const stop =
        all.find((item) => item === active) ??
        (current.current !== null && all.includes(current.current) ? current.current : all[0])
      for (const item of all) item.tabIndex = item === stop ? 0 : -1
      current.current = stop ?? null
    }
    apply()
    const mutations = new MutationObserver(apply)
    mutations.observe(element, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "hidden", "aria-disabled", "class"],
    })
    // Items shown or hidden by a media query change the toolbar's size, not its markup.
    const sizes = new ResizeObserver(apply)
    sizes.observe(element)
    const onFocusIn = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || !itemsOf(root.current).includes(event.target))
        return
      current.current = event.target
      apply()
    }
    element.addEventListener("focusin", onFocusIn)
    return () => {
      mutations.disconnect()
      sizes.disconnect()
      element.removeEventListener("focusin", onFocusIn)
    }
  }, [])

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event)
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
    const target = event.target as Element
    if (typing(target)) return
    const [back, forward] =
      orientation === "horizontal" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]
    const rtl = orientation === "horizontal" && getComputedStyle(target).direction === "rtl"
    const all = itemsOf(root.current)
    const index = all.findIndex((item) => item === target || item.contains(target))
    if (index < 0) return
    let next: number
    if (event.key === forward) next = rtl ? index - 1 : index + 1
    else if (event.key === back) next = rtl ? index + 1 : index - 1
    else if (event.key === "Home") next = 0
    else if (event.key === "End") next = all.length - 1
    else return
    event.preventDefault()
    all[(next + all.length) % all.length]?.focus()
  }

  return (
    // oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- focus goes to its items, one of which is always tabbable
    <div
      ref={(element) => {
        root.current = element
        if (typeof ref === "function") return ref(element)
        if (ref) ref.current = element
      }}
      role="toolbar"
      aria-orientation={orientation}
      onKeyDown={move}
      {...props}
    />
  )
}
