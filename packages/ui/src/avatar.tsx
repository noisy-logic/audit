import { Avatar as AvatarPrimitive } from "@base-ui/react/avatar"
import { cn } from "cn"

export function Avatar({
  className,
  ...props
}: Omit<AvatarPrimitive.Root.Props, "className"> & { readonly className?: string }) {
  return (
    <AvatarPrimitive.Root
      className={cn(
        "relative inline-flex size-6 shrink-0 overflow-hidden rounded-full bg-recessed align-middle select-none",
        className,
      )}
      {...props}
    />
  )
}

/** Initials or an icon, shown while there is no image. */
export function AvatarFallback({
  className,
  ...props
}: Omit<AvatarPrimitive.Fallback.Props, "className"> & { readonly className?: string }) {
  return (
    <AvatarPrimitive.Fallback
      className={cn(
        "flex size-full items-center justify-center text-xs font-medium text-fg",
        className,
      )}
      {...props}
    />
  )
}
