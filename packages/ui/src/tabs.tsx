import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cn } from "cn"

/** Tabs: `variant="underline"` (default) for page sections, `"segmented"` for compact panels. */
export function Tabs({
  className,
  ...props
}: Omit<TabsPrimitive.Root.Props, "className"> & { readonly className?: string }) {
  return <TabsPrimitive.Root className={cn("flex flex-col gap-3", className)} {...props} />
}

export function TabsList({
  className,
  variant = "underline",
  ...props
}: Omit<TabsPrimitive.List.Props, "className"> & {
  readonly className?: string
  readonly variant?: "underline" | "segmented"
}) {
  return (
    <TabsPrimitive.List
      data-variant={variant}
      className={cn(
        "group/tabs-list relative flex w-fit items-center",
        variant === "underline"
          ? "gap-4 border-b border-hairline"
          : "gap-0.5 rounded-lg border border-line bg-recessed p-0.5",
        className,
      )}
      {...props}
    />
  )
}

export function TabsTrigger({
  className,
  ...props
}: Omit<TabsPrimitive.Tab.Props, "className"> & { readonly className?: string }) {
  return (
    <TabsPrimitive.Tab
      className={cn(
        "inline-flex cursor-pointer items-center justify-center gap-1.5 text-base font-medium whitespace-nowrap text-fg-muted select-none hover:text-fg focus-visible:outline-2 focus-visible:outline-focus data-active:text-fg data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "group-data-[variant=underline]/tabs-list:-mb-px group-data-[variant=underline]/tabs-list:h-(--control-md) group-data-[variant=underline]/tabs-list:border-b-2 group-data-[variant=underline]/tabs-list:border-transparent group-data-[variant=underline]/tabs-list:data-active:border-fg",
        "group-data-[variant=segmented]/tabs-list:h-[calc(var(--control-md)-6px)] group-data-[variant=segmented]/tabs-list:rounded-md group-data-[variant=segmented]/tabs-list:px-2 group-data-[variant=segmented]/tabs-list:data-active:bg-surface group-data-[variant=segmented]/tabs-list:data-active:shadow-xs group-data-[variant=segmented]/tabs-list:data-active:ring-1 group-data-[variant=segmented]/tabs-list:data-active:ring-line",
        className,
      )}
      {...props}
    />
  )
}

export function TabsContent({
  className,
  ...props
}: Omit<TabsPrimitive.Panel.Props, "className"> & { readonly className?: string }) {
  return (
    <TabsPrimitive.Panel
      className={cn(
        "min-w-0 flex-1 rounded-sm outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
        className,
      )}
      {...props}
    />
  )
}
