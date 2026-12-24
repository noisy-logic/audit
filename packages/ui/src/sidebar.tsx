import { useLingui } from "@lingui/react/macro"
import { useRender } from "@base-ui/react/use-render"
import { cn } from "cn"
import { PanelLeftIcon } from "lucide-react"
import * as React from "react"
import { Button, type ButtonProps } from "./button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx"
import { useIsMobile } from "./use-mobile.ts"

const SIDEBAR_STORAGE_KEY = "audit.sidebar"
const SIDEBAR_WIDTH_STORAGE_KEY = "audit.sidebar.width"
/** Open width bounds and default, in CSS pixels. */
export const SIDEBAR_MIN_WIDTH = 220
export const SIDEBAR_MAX_WIDTH = 360
export const SIDEBAR_DEFAULT_WIDTH = 260
const SIDEBAR_WIDTH_RAIL = "57px"
/** Arrow-key step of the resize handle. */
const RESIZE_STEP = 10
// Ctrl/⌘+\ rather than ⌘B, which the editor uses for bold.
const SIDEBAR_KEYBOARD_SHORTCUT = "\\"
/** Hover time before a collapsed rail peeks open, and grace time before it closes again. */
const PEEK_OPEN_DELAY = 200
const PEEK_CLOSE_DELAY = 250

const readStorage = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

const writeStorage = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Storage can be unavailable (private mode); the state still applies.
  }
}

const clampWidth = (width: number): number =>
  Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)))

/** Storage key of the choice made in one layout context; the wide context keeps the old key. */
const choiceKey = (context: string | undefined): string =>
  context === undefined ? SIDEBAR_STORAGE_KEY : `${SIDEBAR_STORAGE_KEY}.${context}`

/** The person's stored choice in a context: open, collapsed, or none yet. */
const readChoice = (key: string): boolean | undefined => {
  const stored = readStorage(key)
  return stored === "expanded" ? true : stored === "collapsed" ? false : undefined
}

/** Reads the persisted open width, clamped to the allowed range. */
export function readSidebarWidth(): number {
  const stored = Number(readStorage(SIDEBAR_WIDTH_STORAGE_KEY))
  return Number.isFinite(stored) && stored > 0 ? clampWidth(stored) : SIDEBAR_DEFAULT_WIDTH
}

interface SidebarContextValue {
  /** Desktop: expanded (true) or collapsed to the icon rail. */
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
  /** Below 768 px the app shows the sidebar in its own drawer. */
  readonly isMobile: boolean
  readonly openMobile: boolean
  readonly setOpenMobile: (open: boolean) => void
  readonly toggleSidebar: () => void
  /** Open width in pixels (220 to 360). `persist` writes it to storage. */
  readonly width: number
  readonly setWidth: (width: number, persist: boolean) => void
  /** The collapsed rail is temporarily shown open while the pointer rests on it. */
  readonly peek: boolean
  readonly setPeek: (peek: boolean) => void
  /** Items show as icons only: collapsed on desktop and not peeking. */
  readonly rail: boolean
}

const SidebarContext = React.createContext<SidebarContextValue | null>(null)

export function useSidebar(): SidebarContextValue {
  const context = React.useContext(SidebarContext)
  if (context === null) throw new Error("useSidebar must be used within a SidebarProvider.")
  return context
}

/**
 * Holds the sidebar state (collapsed, width, peek, phone drawer), persists collapse and width,
 * and toggles it with Ctrl/⌘+\ (ignored while typing, so fields and editors keep their keys).
 *
 * Open or collapsed follows the person's choice in the current layout `context` (e.g. a narrow
 * window, or a page that needs the room); `defaultOpen` applies only until they make one there.
 * The app changes `context` and `defaultOpen` as the window and page change; a choice made in one
 * context is remembered for it and never overridden.
 */
export function SidebarProvider({
  defaultOpen = true,
  context,
  defaultWidth = SIDEBAR_DEFAULT_WIDTH,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  readonly defaultOpen?: boolean
  /** Names the layout context whose choice applies; `undefined` is the wide default. */
  readonly context?: string | undefined
  readonly defaultWidth?: number
}) {
  const isMobile = useIsMobile()
  const [openMobile, setOpenMobile] = React.useState(false)
  const key = choiceKey(context)
  // Choices made in this page load, by context key; earlier ones come from storage.
  const [choices, setChoices] = React.useState<Readonly<Record<string, boolean>>>({})
  const open = choices[key] ?? readChoice(key) ?? defaultOpen
  const [width, setWidthState] = React.useState(() => clampWidth(defaultWidth))
  const [peek, setPeek] = React.useState(false)

  const setOpen = React.useCallback(
    (next: boolean) => {
      setChoices((current) => ({ ...current, [key]: next }))
      setPeek(false)
      writeStorage(key, next ? "expanded" : "collapsed")
    },
    [key, setChoices],
  )

  const setWidth = React.useCallback((next: number, persist: boolean) => {
    const clamped = clampWidth(next)
    setWidthState(clamped)
    if (persist) writeStorage(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped))
  }, [])

  const toggleSidebar = React.useCallback(() => {
    if (isMobile) setOpenMobile((value) => !value)
    else setOpen(!open)
  }, [isMobile, open, setOpen])

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== SIDEBAR_KEYBOARD_SHORTCUT || !(event.metaKey || event.ctrlKey)) return
      if (event.altKey || event.shiftKey) return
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

  const rail = !open && !peek && !isMobile
  const value = React.useMemo<SidebarContextValue>(
    () => ({
      open,
      setOpen,
      isMobile,
      openMobile,
      setOpenMobile,
      toggleSidebar,
      width,
      setWidth,
      peek,
      setPeek,
      rail,
    }),
    [open, setOpen, isMobile, openMobile, toggleSidebar, width, setWidth, peek, rail],
  )

  return (
    <SidebarContext.Provider value={value}>
      <div
        style={
          {
            "--sidebar-width": `${width}px`,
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

/** Whether the element with focus sits outside `panel` but under the area a peek would cover. */
function peekWouldCover(panel: HTMLElement, width: number): boolean {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || active === document.body || panel.contains(active)) {
    return false
  }
  const box = panel.getBoundingClientRect()
  const rtl = getComputedStyle(panel).direction === "rtl"
  const start = rtl ? box.right - width : box.left
  const end = rtl ? box.right : box.left + width
  const target = active.getBoundingClientRect()
  if (target.width === 0 && target.height === 0) return false
  return target.left < end && target.right > start
}

/**
 * The navigation column, from 768 px, as a complementary landmark (name it with `aria-label`).
 * It is `width` wide when open and a 57 px icon rail when collapsed (`data-collapsed`); a mouse
 * resting on the rail peeks it open over the page (`data-peek`) without moving focus, and never
 * while that would cover the focused element. Below 768 px it renders nothing: the app shows its
 * views in a drawer instead.
 */
export function Sidebar({ className, children, ...props }: React.ComponentProps<"aside">) {
  const { isMobile, open, peek, setPeek, rail, width } = useSidebar()
  const panelRef = React.useRef<HTMLElement>(null)
  const timer = React.useRef<number | undefined>(undefined)
  const hovering = React.useRef(false)

  const clearTimer = () => {
    window.clearTimeout(timer.current)
    timer.current = undefined
  }
  React.useEffect(() => () => window.clearTimeout(timer.current), [])

  // A peek ends as soon as focus moves to the page or Escape is pressed.
  React.useEffect(() => {
    if (!peek) return
    const panel = panelRef.current
    const onFocusIn = (event: FocusEvent) => {
      if (panel !== null && event.target instanceof Node && !panel.contains(event.target)) {
        setPeek(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setPeek(false)
    }
    document.addEventListener("focusin", onFocusIn)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("focusin", onFocusIn)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [peek, setPeek])

  if (isMobile) return null

  const onPointerEnter = () => {
    hovering.current = true
    // Back from a short trip outside: the peek stays.
    if (peek) clearTimer()
  }

  // Only a moving mouse asks for a peek. A page can load, or the sidebar collapse, under a mouse
  // that rests there; a peek would then cover the page nobody pointed away from.
  const onPointerMove = (event: React.PointerEvent) => {
    if (open || peek || timer.current !== undefined || event.pointerType !== "mouse") return
    if (event.nativeEvent.movementX === 0 && event.nativeEvent.movementY === 0) return
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      const panel = panelRef.current
      if (hovering.current && panel !== null && !peekWouldCover(panel, width)) setPeek(true)
    }, PEEK_OPEN_DELAY)
  }

  const onPointerLeave = () => {
    hovering.current = false
    clearTimer()
    if (!peek) return
    const close = () => {
      if (hovering.current) return
      // Keep the peek while one of its menus is open; the menu sits outside the panel.
      if ((panelRef.current?.querySelector("[data-popup-open]") ?? null) !== null) {
        timer.current = window.setTimeout(close, PEEK_CLOSE_DELAY)
        return
      }
      setPeek(false)
    }
    timer.current = window.setTimeout(close, PEEK_CLOSE_DELAY)
  }

  return (
    <div
      data-collapsed={open ? undefined : ""}
      className="sticky top-0 z-40 hidden h-svh w-(--sidebar-width) shrink-0 data-collapsed:w-(--sidebar-width-rail) md:block"
    >
      <aside
        ref={panelRef}
        data-sidebar=""
        data-collapsed={rail ? "" : undefined}
        data-peek={peek ? "" : undefined}
        onPointerEnter={onPointerEnter}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        className={cn(
          "group/sidebar absolute inset-y-0 start-0 z-30 flex w-(--sidebar-width) flex-col border-e border-hairline bg-canvas text-fg data-collapsed:w-(--sidebar-width-rail) data-peek:z-40 data-peek:shadow-popup",
          className,
        )}
        {...props}
      >
        {children}
      </aside>
    </div>
  )
}

/** Collapses or expands the sidebar; below 768 px it opens the app's drawer. */
export function SidebarTrigger({ onClick, ...props }: ButtonProps) {
  const { t } = useLingui()
  const { toggleSidebar, isMobile, open, openMobile } = useSidebar()
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={t`Toggle sidebar`}
      aria-expanded={isMobile ? openMobile : open}
      onClick={(event) => {
        onClick?.(event)
        toggleSidebar()
      }}
      {...props}
    >
      <PanelLeftIcon aria-hidden="true" className="rtl:-scale-x-100" />
    </Button>
  )
}

/**
 * The sidebar's end edge. Open: a focusable separator that resizes the sidebar by drag or arrow
 * keys (Home and End jump to the limits), and a click without dragging collapses it. Collapsed:
 * a pointer-only strip that expands it.
 */
export function SidebarResizeHandle() {
  const { t } = useLingui()
  const { open, setOpen, width, setWidth, toggleSidebar } = useSidebar()
  const drag = React.useRef<{ x: number; width: number; moved: boolean; rtl: boolean } | null>(null)

  if (!open) {
    return (
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        title={t`Expand sidebar`}
        onClick={() => setOpen(true)}
        className="absolute inset-y-0 -end-1.5 z-20 w-3 cursor-e-resize rtl:cursor-w-resize"
      />
    )
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl"
    const grow = rtl ? "ArrowLeft" : "ArrowRight"
    const shrink = rtl ? "ArrowRight" : "ArrowLeft"
    let next: number | null = null
    if (event.key === grow) next = width + RESIZE_STEP
    else if (event.key === shrink) next = width - RESIZE_STEP
    else if (event.key === "Home") next = SIDEBAR_MIN_WIDTH
    else if (event.key === "End") next = SIDEBAR_MAX_WIDTH
    if (next === null) return
    event.preventDefault()
    setWidth(next, true)
  }

  return (
    <div
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a focusable resize handle, not a thematic break
      role="separator"
      aria-orientation="vertical"
      aria-label={t`Resize sidebar`}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-valuenow={width}
      tabIndex={0}
      title={t`Drag to resize, click to collapse`}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = {
          x: event.clientX,
          width,
          moved: false,
          rtl: getComputedStyle(event.currentTarget).direction === "rtl",
        }
      }}
      onPointerMove={(event) => {
        const state = drag.current
        if (state === null) return
        const delta = (event.clientX - state.x) * (state.rtl ? -1 : 1)
        if (Math.abs(delta) > 3) state.moved = true
        if (state.moved) setWidth(state.width + delta, false)
      }}
      onPointerUp={(event) => {
        const state = drag.current
        drag.current = null
        if (state === null) return
        if (state.moved) {
          const delta = (event.clientX - state.x) * (state.rtl ? -1 : 1)
          setWidth(state.width + delta, true)
        } else toggleSidebar()
      }}
      onPointerCancel={() => {
        drag.current = null
      }}
      className="absolute inset-y-0 -end-1.5 z-20 w-3 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:start-1/2 after:w-px after:-translate-x-1/2 hover:after:w-0.5 hover:after:bg-line focus-visible:after:w-0.5 focus-visible:after:bg-focus"
    />
  )
}

/** The content column next to the sidebar. */
export function SidebarInset({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("relative flex min-w-0 flex-1 flex-col", className)} {...props} />
}

export function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("flex flex-col gap-1 p-2 group-data-collapsed/sidebar:px-2.5", className)}
      {...props}
    />
  )
}

export function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex flex-col gap-1 border-t border-hairline p-2 group-data-collapsed/sidebar:px-2.5",
        className,
      )}
      {...props}
    />
  )
}

/** Room kept between the current item and the scroll edge, and the height of the edge fade. */
const SCROLL_EDGE = 32

/**
 * The scrolling middle of a sidebar view. It scrolls the current item (`aria-current="page"`)
 * into view whenever a different item becomes current, and fades the edge where more items are
 * hidden, so a cut row reads as "more below" rather than as a glitch.
 */
export function SidebarContent({
  className,
  style,
  onScroll,
  ...props
}: React.ComponentProps<"div">) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [edges, setEdges] = React.useState({ top: false, bottom: false })

  const measure = React.useCallback(() => {
    const element = ref.current
    if (element === null) return
    const top = element.scrollTop > 1
    const bottom = element.scrollTop + element.clientHeight < element.scrollHeight - 1
    setEdges((current) =>
      current.top === top && current.bottom === bottom ? current : { top, bottom },
    )
  }, [])

  React.useEffect(() => {
    const element = ref.current
    if (element === null) return
    let shown: Element | null = null
    const update = () => {
      const active = element.querySelector('[aria-current="page"]')
      if (active !== null && active !== shown) {
        // Scrolls this container only; `scrollIntoView` would move the page as well.
        const item = active.getBoundingClientRect()
        const box = element.getBoundingClientRect()
        if (item.top < box.top + SCROLL_EDGE) element.scrollTop -= box.top + SCROLL_EDGE - item.top
        else if (item.bottom > box.bottom - SCROLL_EDGE) {
          element.scrollTop += item.bottom - box.bottom + SCROLL_EDGE
        }
      }
      shown = active
      measure()
    }
    update()
    const mutations = new MutationObserver(update)
    mutations.observe(element, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-current"],
    })
    const resize = new ResizeObserver(measure)
    resize.observe(element)
    return () => {
      mutations.disconnect()
      resize.disconnect()
    }
  }, [measure])

  const mask =
    edges.top || edges.bottom
      ? `linear-gradient(to bottom, ${edges.top ? "transparent" : "#000"}, #000 ${SCROLL_EDGE}px, #000 calc(100% - ${SCROLL_EDGE}px), ${edges.bottom ? "transparent" : "#000"})`
      : undefined
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-width:thin]",
        className,
      )}
      style={mask === undefined ? style : { maskImage: mask, ...style }}
      onScroll={(event) => {
        measure()
        onScroll?.(event)
      }}
      {...props}
      ref={ref}
    />
  )
}

/** One titled section of a view. In the rail its title is read by screen readers only. */
export function SidebarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "relative flex w-full min-w-0 flex-col px-2 py-1.5 group-data-collapsed/sidebar:px-2.5",
        className,
      )}
      {...props}
    />
  )
}

export function SidebarGroupLabel({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex h-7 shrink-0 items-center px-2 text-xs font-medium text-fg-muted group-data-collapsed/sidebar:sr-only",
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
        "absolute top-2 end-3 flex size-6 items-center justify-center rounded-md text-fg-muted outline-none hover:bg-tint hover:text-fg focus-visible:outline-2 focus-visible:outline-focus group-data-collapsed/sidebar:hidden max-md:top-0.5 max-md:size-11 [&>svg]:size-4 [&>svg]:shrink-0",
        className,
      )}
      {...props}
    />
  )
}

export function SidebarMenu({ className, ...props }: React.ComponentProps<"ul">) {
  return <ul className={cn("flex w-full min-w-0 flex-col gap-px", className)} {...props} />
}

export function SidebarMenuItem({ className, ...props }: React.ComponentProps<"li">) {
  return <li className={cn("group/menu-item relative", className)} {...props} />
}

const menuButtonClass =
  "relative flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-start text-base text-fg outline-none hover:bg-tint focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus disabled:pointer-events-none disabled:opacity-50 data-active:bg-tint data-active:font-medium data-popup-open:bg-tint max-md:h-11 group-data-collapsed/sidebar:size-9 group-data-collapsed/sidebar:justify-center group-data-collapsed/sidebar:px-0 [&_svg]:size-4 [&_svg]:shrink-0"

/**
 * A row of a sidebar view. `render` makes it a link (`render={<Link to="/" />}`); `isActive`
 * marks the current page (`aria-current`). Put the visible text in `SidebarMenuLabel` so it stays
 * the accessible name in the rail, where `tooltip` shows it on hover and focus.
 */
export function SidebarMenuButton({
  render,
  ref,
  isActive = false,
  tooltip,
  className,
  ...props
}: useRender.ComponentProps<"button"> & {
  readonly isActive?: boolean
  readonly tooltip?: string
}) {
  const { rail } = useSidebar()
  const button = useRender({
    render,
    ref,
    defaultTagName: "button",
    props: {
      ...props,
      "aria-current": isActive ? "page" : undefined,
      "data-active": isActive ? "" : undefined,
      className: cn(menuButtonClass, className),
    },
  })
  if (tooltip === undefined) return button
  return (
    <Tooltip disabled={!rail}>
      <TooltipTrigger render={button} />
      <TooltipContent side="right">{tooltip}</TooltipContent>
    </Tooltip>
  )
}

/** The text of a menu row: truncated when open, read by screen readers only in the rail. */
export function SidebarMenuLabel({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn("min-w-0 flex-1 truncate group-data-collapsed/sidebar:sr-only", className)}
      {...props}
    />
  )
}

/**
 * A count inside a menu row, e.g. unread messages. `label` is what screen readers hear in its
 * place ("3 unread"). In the rail the count becomes a dot on the icon; the label stays.
 */
export function SidebarMenuBadge({
  count,
  label,
  className,
}: {
  readonly count: number
  readonly label: string
  readonly className?: string
}) {
  if (count <= 0) return null
  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "ms-auto flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md bg-recessed px-1 text-xs font-medium text-fg tabular-nums ring-1 ring-hairline group-data-collapsed/sidebar:hidden",
          className,
        )}
      >
        {count > 99 ? "99+" : count}
      </span>
      <span
        aria-hidden="true"
        className="absolute end-1.5 top-1.5 hidden size-2 rounded-full bg-accent ring-2 ring-canvas group-data-collapsed/sidebar:block"
      />
      <span className="sr-only">{label}</span>
    </>
  )
}
