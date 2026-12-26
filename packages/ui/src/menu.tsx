import { Menu as MenuPrimitive } from "@base-ui/react/menu"
import { cn } from "cn"
import { CheckIcon, ChevronRightIcon } from "lucide-react"
import type * as React from "react"
import { itemClass, popupClass } from "./popup.ts"
import { usePortalAttributes } from "./portal-scope.tsx"

/**
 * A menu of actions opened by a button. Arrow keys move, typing jumps to an item, Enter or Space
 * picks it and Escape closes and returns focus to the trigger. Items also serve `ContextMenu`.
 */
export const Menu = MenuPrimitive.Root
export const MenuTrigger = MenuPrimitive.Trigger
export const MenuGroup = MenuPrimitive.Group
export const MenuRadioGroup = MenuPrimitive.RadioGroup
export const MenuSub = MenuPrimitive.SubmenuRoot

type ClassName = { readonly className?: string }

export function MenuContent({
  className,
  side = "bottom",
  align = "start",
  sideOffset = 4,
  alignOffset = 0,
  ...props
}: Omit<MenuPrimitive.Popup.Props, "className"> &
  Pick<MenuPrimitive.Positioner.Props, "side" | "align" | "sideOffset" | "alignOffset"> &
  ClassName) {
  return (
    <MenuPrimitive.Portal {...usePortalAttributes()}>
      <MenuPrimitive.Positioner
        className="z-50 outline-none"
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
      >
        <MenuPrimitive.Popup
          data-slot="menu-popup"
          className={cn(
            popupClass,
            "max-h-(--available-height) min-w-44 overflow-y-auto p-1",
            className,
          )}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  )
}

export function MenuSubContent(props: React.ComponentProps<typeof MenuContent>) {
  return <MenuContent side="inline-end" sideOffset={0} alignOffset={-4} {...props} />
}

/** `variant="destructive"` marks an action that deletes or cannot be undone. */
export function MenuItem({
  className,
  variant = "default",
  ...props
}: Omit<MenuPrimitive.Item.Props, "className"> &
  ClassName & { readonly variant?: "default" | "destructive" }) {
  return (
    <MenuPrimitive.Item
      data-variant={variant}
      className={cn(itemClass, "data-[variant=destructive]:text-danger", className)}
      {...props}
    />
  )
}

/** A menu item that navigates, e.g. `render={<Link to="/settings" />}`. Closes the menu. */
export function MenuLinkItem({
  className,
  closeOnClick = true,
  ...props
}: Omit<MenuPrimitive.LinkItem.Props, "className"> & ClassName) {
  return (
    <MenuPrimitive.LinkItem
      closeOnClick={closeOnClick}
      className={cn(itemClass, className)}
      {...props}
    />
  )
}

export function MenuRadioItem({
  className,
  children,
  ...props
}: Omit<MenuPrimitive.RadioItem.Props, "className"> & ClassName) {
  return (
    <MenuPrimitive.RadioItem className={cn(itemClass, "pe-8", className)} {...props}>
      {children}
      <MenuPrimitive.RadioItemIndicator className="absolute end-2 flex size-4 items-center justify-center">
        <CheckIcon aria-hidden="true" />
      </MenuPrimitive.RadioItemIndicator>
    </MenuPrimitive.RadioItem>
  )
}

export function MenuSubTrigger({
  className,
  children,
  ...props
}: Omit<MenuPrimitive.SubmenuTrigger.Props, "className"> & ClassName) {
  return (
    <MenuPrimitive.SubmenuTrigger
      className={cn(itemClass, "data-popup-open:bg-tint", className)}
      {...props}
    >
      {children}
      <ChevronRightIcon aria-hidden="true" className="ms-auto rtl:rotate-180" />
    </MenuPrimitive.SubmenuTrigger>
  )
}

/** A label for the enclosing `MenuGroup` or `MenuRadioGroup`. */
export function MenuLabel({
  className,
  ...props
}: Omit<MenuPrimitive.GroupLabel.Props, "className"> & ClassName) {
  return (
    <MenuPrimitive.GroupLabel
      className={cn("px-2 py-1.5 text-xs font-medium text-fg-muted", className)}
      {...props}
    />
  )
}

export function MenuSeparator({ className }: ClassName) {
  return <MenuPrimitive.Separator className={cn("-mx-1 my-1 h-px bg-hairline", className)} />
}

export function MenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return <span className={cn("ms-auto ps-4 text-xs text-fg-muted", className)} {...props} />
}
