import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"
import * as React from "react"
import { CloseButton } from "./dialog.tsx"
import { backdropClass } from "./popup.ts"
import { usePortalAttributes } from "./portal-scope.tsx"

/** A dialog docked to an edge of the screen. */
export const Sheet = SheetPrimitive.Root
export const SheetTrigger = SheetPrimitive.Trigger
export const SheetClose = SheetPrimitive.Close

const SIDES = {
  left: "inset-y-0 start-0 h-full w-3/4 border-e sm:max-w-sm data-ending-style:-translate-x-full data-starting-style:-translate-x-full rtl:data-ending-style:translate-x-full rtl:data-starting-style:translate-x-full",
  right:
    "inset-y-0 end-0 h-full w-3/4 border-s sm:max-w-sm data-ending-style:translate-x-full data-starting-style:translate-x-full rtl:data-ending-style:-translate-x-full rtl:data-starting-style:-translate-x-full",
} as const

const CloseGutter = React.createContext(false)

export function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  ...props
}: Omit<SheetPrimitive.Popup.Props, "className"> & {
  readonly className?: string
  readonly side?: keyof typeof SIDES
  readonly showCloseButton?: boolean
}) {
  return (
    <SheetPrimitive.Portal {...usePortalAttributes()}>
      <SheetPrimitive.Backdrop className={backdropClass} />
      <SheetPrimitive.Popup
        data-side={side}
        className={cn(
          "fixed z-50 flex flex-col gap-4 bg-surface text-base text-fg shadow-lg outline-none transition-transform duration-150",
          SIDES[side],
          className,
        )}
        {...props}
      >
        <CloseGutter.Provider value={showCloseButton}>{children}</CloseGutter.Provider>
        {showCloseButton && <CloseButton className="absolute top-3 end-3" />}
      </SheetPrimitive.Popup>
    </SheetPrimitive.Portal>
  )
}

export function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  const closable = React.useContext(CloseGutter)
  return (
    <div className={cn("flex flex-col gap-1 p-4", closable && "pe-12", className)} {...props} />
  )
}

export function SheetTitle({
  className,
  ...props
}: Omit<SheetPrimitive.Title.Props, "className"> & { readonly className?: string }) {
  return <SheetPrimitive.Title className={cn("text-lg font-semibold", className)} {...props} />
}

export function SheetDescription({
  className,
  ...props
}: Omit<SheetPrimitive.Description.Props, "className"> & { readonly className?: string }) {
  return (
    <SheetPrimitive.Description className={cn("text-base text-fg-muted", className)} {...props} />
  )
}
