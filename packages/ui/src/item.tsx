import { cn } from "cn"
import type * as React from "react"

/** A list row: `ItemContent` holds a title and a description. */
export function Item({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"div"> & { size?: "default" | "sm" }) {
  return (
    <div
      data-size={size}
      className={cn(
        "flex w-full items-center gap-3 rounded-md px-3 py-2 text-base data-[size=sm]:gap-2 data-[size=sm]:py-1.5",
        className,
      )}
      {...props}
    />
  )
}

export function ItemContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex min-w-0 flex-1 flex-col gap-0.5", className)} {...props} />
}

export function ItemTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("truncate font-medium", className)} {...props} />
}

export function ItemDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <p className={cn("truncate text-sm text-fg-muted", className)} {...props} />
}
