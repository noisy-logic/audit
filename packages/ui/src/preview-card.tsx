import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card"
import { cn } from "cn"
import { popupClass } from "./popup.ts"
import { usePortalAttributes } from "./portal-scope.tsx"

/** A card shown while a link is hovered or focused, for a preview of what it points to. */
export const PreviewCard = PreviewCardPrimitive.Root

export function PreviewCardTrigger({ delay = 400, ...props }: PreviewCardPrimitive.Trigger.Props) {
  return <PreviewCardPrimitive.Trigger delay={delay} {...props} />
}

export function PreviewCardContent({
  className,
  side = "bottom",
  align = "center",
  ...props
}: Omit<PreviewCardPrimitive.Popup.Props, "className"> &
  Pick<PreviewCardPrimitive.Positioner.Props, "side" | "align"> & { readonly className?: string }) {
  return (
    <PreviewCardPrimitive.Portal {...usePortalAttributes()}>
      <PreviewCardPrimitive.Positioner className="z-50" side={side} align={align} sideOffset={4}>
        <PreviewCardPrimitive.Popup className={cn(popupClass, "w-64 p-3", className)} {...props} />
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  )
}
