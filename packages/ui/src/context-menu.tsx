import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu"
import { cn } from "cn"
import * as React from "react"
import { popupClass } from "./popup.ts"
import { usePortalAttributes } from "./portal-scope.tsx"

/** Whether the menu is being opened from the keyboard (Shift+F10 or the context-menu key). */
const KeyboardOpen = React.createContext<React.RefObject<boolean>>({ current: false })

/** Whether the menu is open, for the touch that opened it. */
const Open = React.createContext<React.RefObject<boolean>>({ current: false })

/**
 * A menu opened by a right click, a long press, Shift+F10 or the context-menu key on its trigger.
 * Fill it with the items of `menu.tsx`. A keyboard open puts focus on the first item.
 */
export function ContextMenu({ onOpenChange, ...props }: ContextMenuPrimitive.Root.Props) {
  const fromKeyboardRef = React.useRef(false)
  const openRef = React.useRef(false)
  return (
    <KeyboardOpen.Provider value={fromKeyboardRef}>
      <Open.Provider value={openRef}>
        <ContextMenuPrimitive.Root
          onOpenChange={(open, details) => {
            openRef.current = open
            onOpenChange?.(open, details)
          }}
          {...props}
        />
      </Open.Provider>
    </KeyboardOpen.Provider>
  )
}

export function ContextMenuTrigger({
  onKeyDown,
  onTouchEnd,
  ...props
}: ContextMenuPrimitive.Trigger.Props) {
  const fromKeyboardRef = React.useContext(KeyboardOpen)
  const openRef = React.useContext(Open)
  return (
    <ContextMenuPrimitive.Trigger
      onKeyDown={(event) => {
        fromKeyboardRef.current =
          event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)
        onKeyDown?.(event)
      }}
      // Lifting the finger of the long press that opened the menu makes the browser send a mouse
      // click, which lands on the backdrop and would close the menu again.
      onTouchEnd={(event) => {
        if (openRef.current && event.cancelable) event.preventDefault()
        onTouchEnd?.(event)
      }}
      {...props}
    />
  )
}

export function ContextMenuContent({
  className,
  ...props
}: Omit<ContextMenuPrimitive.Popup.Props, "className"> & { readonly className?: string }) {
  const fromKeyboardRef = React.useContext(KeyboardOpen)
  // Base UI focuses the popup itself, as for a pointer open; move on to the first item after it.
  const focusFirstItem = React.useCallback(
    (popup: HTMLDivElement | null) => {
      if (popup === null || !fromKeyboardRef.current) return
      fromKeyboardRef.current = false
      requestAnimationFrame(() =>
        popup.querySelector<HTMLElement>('[role^="menuitem"]:not([data-disabled])')?.focus(),
      )
    },
    [fromKeyboardRef],
  )
  return (
    <ContextMenuPrimitive.Portal {...usePortalAttributes()}>
      <ContextMenuPrimitive.Positioner className="z-50 outline-none">
        <ContextMenuPrimitive.Popup
          ref={focusFirstItem}
          data-slot="menu-popup"
          className={cn(
            popupClass,
            "max-h-(--available-height) min-w-44 overflow-y-auto p-1",
            className,
          )}
          {...props}
        />
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  )
}
