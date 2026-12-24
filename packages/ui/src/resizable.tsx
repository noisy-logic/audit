import { cn } from "cn"
import * as ResizablePrimitive from "react-resizable-panels"

export function ResizablePanelGroup({ className, ...props }: ResizablePrimitive.GroupProps) {
  return (
    <ResizablePrimitive.Group
      className={cn("flex h-full w-full aria-[orientation=vertical]:flex-col", className)}
      {...props}
    />
  )
}

export const ResizablePanel = ResizablePrimitive.Panel

/** The drag handle between panels; `withHandle` shows a grip. Arrow keys resize too. */
export function ResizableHandle({
  withHandle,
  className,
  ...props
}: ResizablePrimitive.SeparatorProps & { withHandle?: boolean }) {
  return (
    <ResizablePrimitive.Separator
      className={cn(
        "relative flex w-px items-center justify-center bg-hairline outline-none after:absolute after:inset-y-0 after:start-1/2 after:w-2 after:-translate-x-1/2 focus-visible:bg-focus aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-full aria-[orientation=horizontal]:after:inset-x-0 aria-[orientation=horizontal]:after:h-2 aria-[orientation=horizontal]:after:w-full",
        className,
      )}
      {...props}
    >
      {withHandle && <div className="z-10 h-6 w-1 shrink-0 rounded-full bg-line" />}
    </ResizablePrimitive.Separator>
  )
}
