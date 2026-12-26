import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"
import { cn } from "cn"
import { usePortalAttributes } from "./portal-scope.tsx"

/** Shares open delays between tooltips. Mounted once by the app shell. */
export function TooltipProvider({ delay = 0, ...props }: TooltipPrimitive.Provider.Props) {
  return <TooltipPrimitive.Provider delay={delay} {...props} />
}

/** Opens on hover and on keyboard focus of its trigger. `disabled` keeps it closed. */
export const Tooltip = TooltipPrimitive.Root
export const TooltipTrigger = TooltipPrimitive.Trigger

export function TooltipContent({
  className,
  side = "top",
  align = "center",
  ...props
}: Omit<TooltipPrimitive.Popup.Props, "className"> &
  Pick<TooltipPrimitive.Positioner.Props, "side" | "align"> & { readonly className?: string }) {
  return (
    <TooltipPrimitive.Portal {...usePortalAttributes()}>
      <TooltipPrimitive.Positioner className="z-50" side={side} align={align} sideOffset={6}>
        <TooltipPrimitive.Popup
          className={cn(
            "max-w-xs origin-(--transform-origin) rounded-md bg-contrast px-2 py-1 text-xs text-contrast-fg transition-[opacity,scale] data-ending-style:scale-95 data-ending-style:opacity-0 data-instant:transition-none data-starting-style:scale-95 data-starting-style:opacity-0",
            className,
          )}
          {...props}
        />
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
}
