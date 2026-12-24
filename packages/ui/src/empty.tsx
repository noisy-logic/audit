import { cn } from "cn"
import type * as React from "react"

const EMPTY_SIZE = {
  sm: "gap-3 p-4",
  default: "gap-4 p-6 md:p-10",
  lg: "gap-5 px-6 py-12 md:py-20",
} as const

/**
 * An empty state: header (media, title, description) and optional content such as actions.
 * `sm` fits a panel or a card, `default` a section of a page, `lg` a whole page.
 */
export function Empty({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"div"> & { readonly size?: keyof typeof EMPTY_SIZE }) {
  return (
    <div
      data-size={size}
      className={cn(
        "group/empty flex min-w-0 flex-1 flex-col items-center justify-center rounded-lg border-dashed text-center text-balance",
        EMPTY_SIZE[size],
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
        "group-data-[size=sm]/empty:data-[variant=icon]:size-8 group-data-[size=sm]/empty:data-[variant=icon]:[&_svg:not([class*='size-'])]:size-4",
        "group-data-[size=lg]/empty:data-[variant=icon]:size-12 group-data-[size=lg]/empty:data-[variant=icon]:[&_svg:not([class*='size-'])]:size-6",
        className,
      )}
      {...props}
    />
  )
}

export function EmptyTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "text-lg font-medium text-fg-strong group-data-[size=sm]/empty:text-base group-data-[size=lg]/empty:text-xl",
        className,
      )}
      {...props}
    />
  )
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
