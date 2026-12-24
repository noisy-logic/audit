import { useLingui } from "@lingui/react/macro"
import { Command as CommandPrimitive } from "cmdk"
import { cn } from "cn"
import { SearchIcon } from "lucide-react"
import type * as React from "react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog.tsx"
import { rowClass } from "./popup.ts"

/**
 * A filterable list of actions (cmdk) in our styles. `label` names its input: cmdk points the
 * input's `aria-labelledby` at this label, which wins over an `aria-label` on `CommandInput`, so
 * without it the field has no name.
 */
export function Command({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive> & { readonly label: string }) {
  return (
    <CommandPrimitive
      className={cn(
        "flex size-full min-h-0 flex-col overflow-hidden bg-surface text-fg",
        className,
      )}
      {...props}
    />
  )
}

/** A `Command` in a modal dialog; the title and description are for screen readers. */
export function CommandDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly description?: string
  readonly children: React.ReactNode
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        // Capped so it ends above the viewport bottom at any zoom; the list scrolls inside.
        className="top-[15vh] flex max-h-[calc(100dvh-15vh-1rem)] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {description !== undefined && (
          <DialogDescription className="sr-only">{description}</DialogDescription>
        )}
        {children}
      </DialogContent>
    </Dialog>
  )
}

export function CommandInput({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <div className="flex items-center gap-2 border-b border-hairline px-3">
      <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
      <CommandPrimitive.Input
        className={cn(
          "h-11 w-full bg-transparent text-base outline-none placeholder:text-fg-muted disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        {...props}
      />
    </div>
  )
}

export function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
  const { t } = useLingui()
  return (
    <CommandPrimitive.List
      label={t`Suggestions`}
      className={cn(
        "max-h-80 min-h-0 scroll-py-1 overflow-x-hidden overflow-y-auto p-1",
        className,
      )}
      {...props}
    />
  )
}

export function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      className={cn("py-6 text-center text-base text-fg-muted", className)}
      {...props}
    />
  )
}

export function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      className={cn(
        "overflow-hidden p-1 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-fg-muted",
        className,
      )}
      {...props}
    />
  )
}

export function CommandItem({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      className={cn(
        rowClass,
        "data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-[selected=true]:bg-tint",
        className,
      )}
      {...props}
    />
  )
}

export function CommandShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return <span className={cn("ms-auto text-xs text-fg-muted", className)} {...props} />
}
