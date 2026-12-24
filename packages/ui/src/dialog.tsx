import { useLingui } from "@lingui/react/macro"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"
import { XIcon } from "lucide-react"
import * as React from "react"
import { Button } from "./button.tsx"
import { backdropClass } from "./popup.ts"
import { usePortalAttributes } from "./portal-scope.tsx"

/** Modal dialog. Controlled with `open`/`onOpenChange`; focus returns to the trigger on close. */
export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogClose = DialogPrimitive.Close

const SIZES = {
  xs: "sm:max-w-72",
  sm: "sm:max-w-96",
  md: "sm:max-w-lg",
  lg: "sm:max-w-3xl",
} as const

/** Whether the enclosing popup shows its close button, so the header keeps a gutter for it. */
const CloseGutter = React.createContext(false)

export type DialogContentProps = Omit<DialogPrimitive.Popup.Props, "className"> & {
  readonly className?: string
  /** Width from 640 px up: 288, 384 (default), 512 or 768 px. */
  readonly size?: keyof typeof SIZES
  readonly showCloseButton?: boolean
}

export function DialogContent({
  className,
  children,
  size = "sm",
  showCloseButton = true,
  ...props
}: DialogContentProps) {
  return (
    <DialogPrimitive.Portal {...usePortalAttributes()}>
      <DialogPrimitive.Backdrop className={backdropClass} />
      <DialogPrimitive.Popup
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-1/2 gap-4 overflow-y-auto rounded-xl bg-surface p-5 text-base text-fg shadow-lg ring-1 ring-line outline-none transition-[opacity,scale] data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0",
          SIZES[size],
          className,
        )}
        {...props}
      >
        <CloseGutter.Provider value={showCloseButton}>{children}</CloseGutter.Provider>
        {showCloseButton && <CloseButton className="absolute top-3 end-3" />}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  )
}

/** The X of a dialog or sheet, labelled "Close" in the user's language. */
export function CloseButton({ className }: { readonly className?: string }) {
  const { t } = useLingui()
  return (
    <DialogPrimitive.Close
      aria-label={t`Close`}
      render={<Button variant="ghost" size="icon-sm" className={className} />}
    >
      <XIcon aria-hidden="true" />
    </DialogPrimitive.Close>
  )
}

/** Title and description. Keeps clear of the close button. */
export function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  const closable = React.useContext(CloseGutter)
  return <div className={cn("flex flex-col gap-1.5", closable && "pe-8", className)} {...props} />
}

/** Actions row, ends aligned from 640 px up, on an elevated band. */
export function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "-mx-5 -mb-5 flex flex-col-reverse gap-2 rounded-b-xl border-t border-hairline bg-elevated px-5 py-3 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    />
  )
}

export function DialogTitle({
  className,
  ...props
}: Omit<DialogPrimitive.Title.Props, "className"> & { readonly className?: string }) {
  return (
    <DialogPrimitive.Title
      className={cn("text-lg leading-snug font-semibold", className)}
      {...props}
    />
  )
}

export function DialogDescription({
  className,
  ...props
}: Omit<DialogPrimitive.Description.Props, "className"> & { readonly className?: string }) {
  return (
    <DialogPrimitive.Description className={cn("text-base text-fg-muted", className)} {...props} />
  )
}
