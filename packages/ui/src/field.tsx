import { cn } from "cn"
import type * as React from "react"
import { Label } from "./label.tsx"

export function FieldGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex w-full flex-col gap-5", className)} {...props} />
}

/**
 * A label, its control and a description. `orientation="responsive"` puts the label beside the
 * control from 768 px up.
 */
export function Field({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<"div"> & { orientation?: "vertical" | "responsive" }) {
  return (
    <div
      data-orientation={orientation}
      className={cn(
        "flex w-full flex-col gap-2",
        orientation === "responsive" && "md:flex-row md:items-center",
        className,
      )}
      {...props}
    />
  )
}

export function FieldContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex flex-1 flex-col gap-1", className)} {...props} />
}

export function FieldLabel({ className, ...props }: React.ComponentProps<typeof Label>) {
  return <Label className={cn("w-fit leading-snug", className)} {...props} />
}

export function FieldDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <p className={cn("text-sm leading-normal text-fg-muted", className)} {...props} />
}
