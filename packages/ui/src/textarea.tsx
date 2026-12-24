import { cn } from "cn"
import type * as React from "react"
import { fieldClass } from "./input.tsx"

export function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      className={cn(fieldClass, "field-sizing-content min-h-16 py-2", className)}
      {...props}
    />
  )
}
