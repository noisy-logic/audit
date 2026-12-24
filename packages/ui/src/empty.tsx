import { cn } from "cn"
import type * as React from "react"

/** An empty state: header (media, title, description) and optional content such as actions. */
export function Empty({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-lg border-dashed p-6 text-center text-balance md:p-10",
        className,
      )}
      {...props}
    />
  )
}

export function EmptyHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex max-w-sm flex-col items-center gap-2", className)} {...props} />
}

/** `variant="icon"` frames the icon in a recessed tile. */
export function EmptyMedia({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & { variant?: "default" | "icon" }) {
  return (
    <div
      data-variant={variant}
      className={cn(
        "mb-1 flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0",
        "data-[variant=icon]:size-10 data-[variant=icon]:rounded-lg data-[variant=icon]:bg-recessed data-[variant=icon]:text-fg data-[variant=icon]:[&_svg:not([class*='size-'])]:size-5",
        className,
      )}
      {...props}
    />
  )
}

export function EmptyTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("text-lg font-medium", className)} {...props} />
}

export function EmptyDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "text-base text-fg-muted [&>a]:text-link [&>a]:underline [&>a]:underline-offset-4",
        className,
      )}
      {...props}
    />
  )
}

export function EmptyContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("flex w-full max-w-sm min-w-0 flex-col items-center gap-3", className)}
      {...props}
    />
  )
}
