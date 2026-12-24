/* oxlint-disable jsx-a11y/prefer-tag-over-role -- an svg icon cannot be an <output> element */
import { useLingui } from "@lingui/react/macro"
import { cn } from "cn"
import { Loader2Icon } from "lucide-react"
import type * as React from "react"

export function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  const { t } = useLingui()
  return (
    <Loader2Icon
      role="status"
      aria-label={t`Loading`}
      className={cn("size-4 motion-safe:animate-spin", className)}
      {...props}
    />
  )
}
