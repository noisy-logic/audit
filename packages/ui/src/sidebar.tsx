import { useLingui } from "@lingui/react/macro"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { PanelLeftIcon } from "lucide-react"
import * as React from "react"
import { Button, type ButtonProps } from "./button.tsx"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "./sheet.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx"
import { useIsMobile } from "./use-mobile.ts"

const SIDEBAR_STORAGE_KEY = "audit.sidebar"
const SIDEBAR_WIDTH = "16.25rem"
const SIDEBAR_WIDTH_RAIL = "3.5625rem"
const SIDEBAR_WIDTH_MOBILE = "18rem"
// Ctrl/⌘+\ rather than ⌘B, which the editor uses for bold.
const SIDEBAR_KEYBOARD_SHORTCUT = "\\"

/** Reads the persisted sidebar state; the sidebar is open unless collapsed. */
export function readSidebarDefaultOpen(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) !== "collapsed"
  } catch {
    return true
  }
}

interface SidebarContextValue {
  /** Desktop: expanded (true) or collapsed to the icon rail. */
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
  /** Below 768 px the sidebar is a sheet. */
  readonly isMobile: boolean
  readonly openMobile: boolean
  readonly setOpenMobile: (open: boolean) => void
  readonly toggleSidebar: () => void
}

const SidebarContext = React.createContext<SidebarContextValue | null>(null)

export function useSidebar(): SidebarContextValue {
  const context = React.useContext(SidebarContext)
  if (context === null) throw new Error("useSidebar must be used within a SidebarProvider.")
  return context
}

/**
 * Holds the sidebar state, persists it, and toggles it with Ctrl/⌘+\ (ignored while typing, so
 * fields and editors keep their own keys).
 */
export function SidebarProvider({
  defaultOpen = true,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<"div"> & { readonly defaultOpen?: boolean }) {
  const isMobile = useIsMobile()
  const [openMobile, setOpenMobile] = React.useState(false)
  const [open, setOpenState] = React.useState(defaultOpen)

  const setOpen = React.useCallback((next: boolean) => {
    setOpenState(next)
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "expanded" : "collapsed")
    } catch {
      // Storage can be unavailable (private mode); the state still applies.
    }
  }, [])

  const toggleSidebar = React.useCallback(() => {
    if (isMobile) setOpenMobile((value) => !value)
    else setOpen(!open)
  }, [isMobile, open, setOpen])

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== SIDEBAR_KEYBOARD_SHORTCUT || !(event.metaKey || event.ctrlKey)) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest("[contenteditable=true], input, textarea"))
      ) {
        return
      }
      event.preventDefault()
      toggleSidebar()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [toggleSidebar])

  const value = React.useMemo<SidebarContextValue>(
    () => ({ open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar }),
    [open, setOpen, isMobile, openMobile, toggleSidebar],
  )

  return (
    <SidebarContext.Provider value={value}>
      <div
        style={
          {
            "--sidebar-width": SIDEBAR_WIDTH,
            "--sidebar-width-rail": SIDEBAR_WIDTH_RAIL,
            ...style,
          } as React.CSSProperties
        }
        className={cn("flex min-h-svh w-full bg-canvas", className)}
        {...props}
      >
        {children}
      </div>
    </SidebarContext.Provider>
  )
}

/**
 * The navigation column. From 768 px it collapses to an icon rail (`data-collapsed`); below, it
 * opens as a sheet from the start edge.
 */
export function Sidebar({ className, children }: React.ComponentProps<"div">) {
  const { t } = useLingui()
  const { isMobile, open, openMobile, setOpenMobile } = useSidebar()

  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile}>
        <SheetContent
          side="left"
          showCloseButton={false}
          data-sidebar=""
          className="w-(--sidebar-width) gap-0 bg-canvas p-0"
          style={{ "--sidebar-width": SIDEBAR_WIDTH_MOBILE } as React.CSSProperties}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{t`Sidebar`}</SheetTitle>
            <SheetDescription>{t`Navigation for the workspace`}</SheetDescription>
          </SheetHeader>
          <div className="flex h-full w-full flex-col">{children}</div>
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <div
      data-sidebar=""
      data-collapsed={open ? undefined : ""}
      className={cn(
        "group/sidebar sticky top-0 hidden h-svh w-(--sidebar-width) shrink-0 flex-col text-fg motion-safe:transition-[width] motion-safe:duration-150 data-collapsed:w-(--sidebar-width-rail) md:flex",
        className,
      )}
    >
      {children}
    </div>
  )
}

/** Opens the mobile sheet or collapses the desktop sidebar. */
export function SidebarTrigger({ onClick, ...props }: ButtonProps) {
  const { t } = useLingui()
  const { toggleSidebar } = useSidebar()
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={t`Toggle sidebar`}
      onClick={(event) => {
        onClick?.(event)
        toggleSidebar()
      }}
      {...props}
    >
      <PanelLeftIcon aria-hidden="true" />
    </Button>
  )
}

/** A thin strip on the sidebar's edge that toggles it on click (pointer users only). */
export function SidebarRail() {
  const { t } = useLingui()
  const { toggleSidebar } = useSidebar()
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={t`Toggle sidebar`}
      title={t`Toggle sidebar`}
      onClick={toggleSidebar}
      className="absolute inset-y-0 -end-2 z-20 hidden w-4 cursor-w-resize after:absolute after:inset-y-0 after:start-1/2 after:w-px hover:after:bg-line group-data-collapsed/sidebar:cursor-e-resize md:block"
    />
  )
}

/** The content column next to the sidebar. */
export function SidebarInset({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "relative flex w-full flex-1 flex-col bg-surface md:my-2 md:me-2 md:rounded-xl md:shadow-xs md:ring-1 md:ring-line",
        className,
      )}
      {...props}
    />
  )
}

export function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex flex-col gap-2 p-2", className)} {...props} />
}

export function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex flex-col gap-2 p-2", className)} {...props} />
}

export function SidebarContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-auto [scrollbar-width:none] group-data-collapsed/sidebar:overflow-hidden",
        className,
      )}
      {...props}
    />
  )
}

export function SidebarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("relative flex w-full min-w-0 flex-col p-2", className)} {...props} />
}

export function SidebarGroupLabel({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex h-8 shrink-0 items-center rounded-md px-2 text-xs font-medium text-fg-muted motion-safe:transition-[margin,opacity] group-data-collapsed/sidebar:-mt-8 group-data-collapsed/sidebar:opacity-0",
        className,
      )}
      {...props}
    />
  )
}

export function SidebarGroupAction({ className, ...props }: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "absolute top-3 end-2 flex size-6 items-center justify-center rounded-md text-fg-muted outline-none hover:bg-tint hover:text-fg focus-visible:outline-2 focus-visible:outline-focus group-data-collapsed/sidebar:hidden max-md:size-11 max-md:top-0.5 [&>svg]:size-4 [&>svg]:shrink-0",
        className,
      )}
      {...props}
    />
  )
}

export function SidebarGroupContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("w-full", className)} {...props} />
}

export function SidebarMenu({ className, ...props }: React.ComponentProps<"ul">) {
  return <ul className={cn("flex w-full min-w-0 flex-col gap-px", className)} {...props} />
}

export function SidebarMenuItem({ className, ...props }: React.ComponentProps<"li">) {
  return <li className={cn("group/menu-item relative", className)} {...props} />
}

const menuButtonVariants = cva(
  "flex w-full items-center gap-2 overflow-hidden rounded-md px-2 text-start text-base text-fg outline-none hover:bg-tint focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus disabled:pointer-events-none disabled:opacity-50 data-active:bg-tint data-active:font-medium data-popup-open:bg-tint group-data-collapsed/sidebar:size-9! group-data-collapsed/sidebar:justify-center group-data-collapsed/sidebar:p-0! [&>span:last-child]:truncate [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      size: {
        default: "h-8 max-md:h-11",
        lg: "h-11 group-data-collapsed/sidebar:[&>*:not(:first-child)]:hidden",
      },
    },
    defaultVariants: { size: "default" },
  },
)

/**
 * A row of the sidebar menu. `render` makes it a link (`render={<Link to="/" />}`); `tooltip`
 * names it while the sidebar is collapsed to icons.
 */
export function SidebarMenuButton({
  render,
  ref,
  isActive = false,
  size,
  tooltip,
  className,
  ...props
}: useRender.ComponentProps<"button"> &
  VariantProps<typeof menuButtonVariants> & {
    readonly isActive?: boolean
    readonly tooltip?: string
  }) {
  const { isMobile, open } = useSidebar()
  const button = useRender({
    render,
    ref,
    defaultTagName: "button",
    props: {
      ...props,
      "data-active": isActive ? "" : undefined,
      className: cn(menuButtonVariants({ size }), className),
    },
  })
  if (tooltip === undefined) return button
  return (
    <Tooltip disabled={open || isMobile}>
      <TooltipTrigger render={button} />
      <TooltipContent side="right">{tooltip}</TooltipContent>
    </Tooltip>
  )
}

/** A count on a menu row, e.g. unread messages. */
export function SidebarMenuBadge({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute end-1.5 top-1.5 flex h-5 min-w-5 items-center justify-center rounded-md bg-recessed px-1 text-xs font-medium text-fg tabular-nums select-none group-data-collapsed/sidebar:hidden max-md:top-3",
        className,
      )}
      {...props}
    />
  )
}
