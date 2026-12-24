import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog"
import { cn } from "cn"
import type * as React from "react"
import { Button } from "./button.tsx"
import { backdropClass } from "./popup.ts"
import { usePortalAttributes } from "./portal-scope.tsx"

/**
 * A dialog that needs an answer: Escape cancels it, an outside click does not. Its confirm action
 * is a plain `Button`; the caller closes the dialog when the action succeeds.
 */
export const AlertDialog = AlertDialogPrimitive.Root

export function AlertDialogContent({
  className,
  ...props
}: Omit<AlertDialogPrimitive.Popup.Props, "className"> & { readonly className?: string }) {
  return (
    <AlertDialogPrimitive.Portal {...usePortalAttributes()}>
      <AlertDialogPrimitive.Backdrop className={backdropClass} />
      <AlertDialogPrimitive.Popup
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-1/2 gap-4 overflow-y-auto rounded-xl bg-surface p-5 text-base text-fg shadow-lg ring-1 ring-line outline-none transition-[opacity,scale] data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0 sm:max-w-md",
          className,
        )}
        {...props}
      />
    </AlertDialogPrimitive.Portal>
  )
}

export function AlertDialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex flex-col gap-1.5", className)} {...props} />
}

export function AlertDialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
      {...props}
    />
  )
}

export function AlertDialogTitle({
  className,
  ...props
}: Omit<AlertDialogPrimitive.Title.Props, "className"> & { readonly className?: string }) {
  return (
    <AlertDialogPrimitive.Title
      className={cn("text-lg leading-snug font-semibold", className)}
      {...props}
    />
  )
}

export function AlertDialogDescription({
  className,
  ...props
}: Omit<AlertDialogPrimitive.Description.Props, "className"> & { readonly className?: string }) {
  return (
    <AlertDialogPrimitive.Description
      className={cn("text-base text-fg-muted", className)}
      {...props}
    />
  )
}

/** Closes the dialog without acting. */
export function AlertDialogCancel({ children }: { readonly children: React.ReactNode }) {
  return (
    <AlertDialogPrimitive.Close render={<Button variant="outline" />}>
      {children}
    </AlertDialogPrimitive.Close>
  )
}
