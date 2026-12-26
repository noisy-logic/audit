import { cn } from "cn"
import type * as React from "react"

/** A surface with a hairline ring. `size="sm"` tightens its padding. */
export function Card({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"div"> & { size?: "default" | "sm" }) {
  return (
    <div
      data-size={size}
      className={cn(
        "group/card flex flex-col gap-4 rounded-lg bg-surface py-4 text-base text-fg shadow-xs ring-1 ring-line data-[size=sm]:gap-3 data-[size=sm]:py-3",
        className,
      )}
      {...props}
    />
  )
}

/** Title, description and an optional `CardAction` placed at the end. */
export function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "grid auto-rows-min items-start gap-1 px-4 has-data-card-action:grid-cols-[1fr_auto] group-data-[size=sm]/card:px-3",
        className,
      )}
      {...props}
    />
  )
}

export function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("text-lg leading-snug font-semibold", className)} {...props} />
}

export function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("text-base text-fg-muted", className)} {...props} />
}

export function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-card-action=""
      className={cn("col-start-2 row-span-2 row-start-1 self-start justify-self-end", className)}
      {...props}
    />
  )
}

export function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("px-4 group-data-[size=sm]/card:px-3", className)} {...props} />
}
