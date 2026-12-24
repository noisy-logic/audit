import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { cn } from "cn"
import { popupClass } from "./popup.ts"
import { usePortalAttributes } from "./portal-scope.tsx"

export const Popover = PopoverPrimitive.Root
export const PopoverTrigger = PopoverPrimitive.Trigger

type Placement = Pick<PopoverPrimitive.Positioner.Props, "side" | "align" | "sideOffset">

export function PopoverContent({
  className,
  side = "bottom",
  align = "center",
  sideOffset = 4,
  ...props
}: Omit<PopoverPrimitive.Popup.Props, "className"> & Placement & { readonly className?: string }) {
  return (
    <PopoverPrimitive.Portal {...usePortalAttributes()}>
      <PopoverPrimitive.Positioner
        className="z-50"
        side={side}
        align={align}
        sideOffset={sideOffset}
      >
        <PopoverPrimitive.Popup className={cn(popupClass, "w-72 p-3", className)} {...props} />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  )
}
