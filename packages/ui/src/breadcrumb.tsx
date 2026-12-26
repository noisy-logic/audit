import { useLingui } from "@lingui/react/macro"
import { useRender } from "@base-ui/react/use-render"
import { cn } from "cn"
import { ChevronRightIcon, MoreHorizontalIcon } from "lucide-react"
import type * as React from "react"

export function Breadcrumb(props: React.ComponentProps<"nav">) {
  const { t } = useLingui()
  return <nav aria-label={t`Breadcrumb`} {...props} />
}

export function BreadcrumbList({ className, ...props }: React.ComponentProps<"ol">) {
  return (
    <ol
      className={cn(
        "flex flex-wrap items-center gap-1.5 text-base break-words text-fg-muted",
        className,
      )}
      {...props}
    />
  )
}

export function BreadcrumbItem({ className, ...props }: React.ComponentProps<"li">) {
  return <li className={cn("inline-flex items-center gap-1", className)} {...props} />
}

export function BreadcrumbLink({
  className,
  render,
  ref,
  ...props
}: useRender.ComponentProps<"a">) {
  return useRender({
    render,
    ref,
    defaultTagName: "a",
    props: { ...props, className: cn("hover:text-fg", className) },
  })
}

export function BreadcrumbPage({ className, ...props }: React.ComponentProps<"span">) {
  return <span aria-current="page" className={cn("font-medium text-fg", className)} {...props} />
}

export function BreadcrumbSeparator({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      role="presentation"
      aria-hidden="true"
      className={cn("[&>svg]:size-3.5 rtl:[&>svg]:rotate-180", className)}
      {...props}
    >
      <ChevronRightIcon />
    </li>
  )
}

/** Stands in for crumbs hidden on narrow screens. */
export function BreadcrumbEllipsis({ className, ...props }: React.ComponentProps<"span">) {
  const { t } = useLingui()
  return (
    <span
      className={cn("flex size-5 items-center justify-center [&>svg]:size-4", className)}
      {...props}
    >
      <MoreHorizontalIcon aria-hidden="true" />
      <span className="sr-only">{t`More`}</span>
    </span>
  )
}
