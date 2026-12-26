import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer"
import { cn } from "cn"
import type * as React from "react"
import { backdropClass } from "./popup.ts"
import { usePortalAttributes } from "./portal-scope.tsx"

/**
 * A bottom sheet that can be swiped down to close. Import it only where it is used: its gesture
 * code stays out of the routes that do not need it.
 */
export const Drawer = DrawerPrimitive.Root
export const DrawerTrigger = DrawerPrimitive.Trigger
export const DrawerClose = DrawerPrimitive.Close

export function DrawerContent({
  className,
  children,
  ...props
}: Omit<DrawerPrimitive.Popup.Props, "className"> & { readonly className?: string }) {
  return (
    <DrawerPrimitive.Portal {...usePortalAttributes()}>
      <DrawerPrimitive.Backdrop
        className={cn(backdropClass, "opacity-[calc(1-var(--drawer-swipe-progress,0))]")}
      />
      <DrawerPrimitive.Viewport className="fixed inset-0 z-50 flex items-end justify-center">
        <DrawerPrimitive.Popup
          className={cn(
            "flex max-h-[85dvh] w-full flex-col overflow-y-auto overscroll-contain rounded-t-xl bg-surface pb-[env(safe-area-inset-bottom)] text-base text-fg shadow-lg ring-1 ring-line outline-none [transform:translateY(var(--drawer-swipe-movement-y,0))] transition-transform duration-200 data-ending-style:[transform:translateY(100%)] data-starting-style:[transform:translateY(100%)] data-swiping:select-none data-swiping:duration-0",
            className,
          )}
          {...props}
        >
          <div aria-hidden="true" className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-line" />
          <DrawerPrimitive.Content className="flex min-h-0 flex-col">
            {children}
          </DrawerPrimitive.Content>
        </DrawerPrimitive.Popup>
      </DrawerPrimitive.Viewport>
    </DrawerPrimitive.Portal>
  )
}

export function DrawerHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex flex-col gap-1 p-4", className)} {...props} />
}

export function DrawerTitle({
  className,
  ...props
}: Omit<DrawerPrimitive.Title.Props, "className"> & { readonly className?: string }) {
  return <DrawerPrimitive.Title className={cn("text-lg font-semibold", className)} {...props} />
}

export function DrawerDescription({
  className,
  ...props
}: Omit<DrawerPrimitive.Description.Props, "className"> & { readonly className?: string }) {
  return (
    <DrawerPrimitive.Description className={cn("text-base text-fg-muted", className)} {...props} />
  )
}
