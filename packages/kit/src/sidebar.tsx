// Named parts: see the note in dialog.tsx.
import * as Dialog from "@kobalte/core/dialog"
import ArrowLeft from "lucide-solid/icons/arrow-left"
import ChevronRight from "lucide-solid/icons/chevron-right"
import PanelLeft from "lucide-solid/icons/panel-left"
import Search from "lucide-solid/icons/search"
import {
  createContext,
  createSignal,
  createUniqueId,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
  useContext,
  type Accessor,
  type JSX,
} from "solid-js"
import { Badge } from "./badge.tsx"
import type { Icon } from "./button.tsx"
import { cx, iconButton, kbd, navIcon, navRail, navRow } from "./recipes.ts"
import { ResizeHandle } from "./resizable.tsx"
import { passEscapeWhenClosed } from "./escape.ts"
import { createReturnFocus } from "./return-focus.ts"
import { createSheetDrag } from "./sheet-drag.ts"
import { useStrings } from "./strings.tsx"

type SidebarState = {
  /** Labels shown: expanded, or a collapsed rail that peeks open under the pointer or focus. */
  wide: Accessor<boolean>
  collapsed: Accessor<boolean>
  /** In the phone drawer, which has no breadcrumb or top bar switcher beside it. */
  mobile: Accessor<boolean>
  toggle: () => void
}

const SidebarContext = createContext<SidebarState>({
  wide: () => true,
  collapsed: () => false,
  mobile: () => false,
  toggle: () => {},
})

export const useSidebar = () => useContext(SidebarContext)

export type SidebarProps = {
  label: string
  header: JSX.Element
  children: JSX.Element
  footer?: JSX.Element
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
  /** Below 768 px the sidebar is a drawer, opened by the top bar's menu button. */
  mobileOpen: boolean
  onMobileOpenChange: (open: boolean) => void
  /** The edge the phone drawer comes from: the side of the button that opens it (`start` by default). */
  mobileSide?: "start" | "end"
  width?: number
  onWidthChange?: (width: number) => void
}

// A 34 px square row with the content's 14 px on each side, and the edge.
const RAIL = 63

/**
 * The app sidebar: 260 px with a `line` edge, resizable from 200 to 480 px, collapsing to a 57 px
 * icon rail (Ctrl/⌘+\ or the footer button) that opens over the page while the pointer or focus
 * is in it. Below 768 px it is a 260 px drawer with a trapped focus that Escape or a swipe closes.
 */
export const Sidebar = (props: SidebarProps) => {
  const strings = useStrings()
  const [peek, setPeek] = createSignal(false)
  const id = createUniqueId()
  const width = () => props.width ?? 260
  const wide = () => !props.collapsed || peek()
  const toggle = () => props.onCollapsedChange(!props.collapsed)
  const closed = passEscapeWhenClosed()
  const drag = createSheetDrag(props.mobileSide === "end" ? "x-right" : "x-left", () =>
    props.onMobileOpenChange(false),
  )
  const returnFocus = createReturnFocus(() => props.mobileOpen)

  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "\\" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        if (window.matchMedia("(min-width: 48rem)").matches) toggle()
        else props.onMobileOpenChange(!props.mobileOpen)
      }
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })

  const panel = (mobile: boolean) => (
    <SidebarContext.Provider
      value={{
        wide: () => mobile || wide(),
        collapsed: () => !mobile && props.collapsed,
        mobile: () => mobile,
        toggle,
      }}
    >
      <div class="flex h-14.5 shrink-0 items-center border-b border-line px-3">{props.header}</div>
      <div class="flex min-h-0 flex-1 flex-col">{props.children}</div>
      <Show when={props.footer}>
        <div
          class={cx(
            "flex shrink-0 items-center gap-1 border-t border-line",
            // The rail stacks the footer's buttons, so none sticks out of it.
            mobile || wide() ? "h-12 px-3" : "flex-col py-2",
            // The drawer on a touch screen has nothing for it (no rail, no keys): no empty bar.
            mobile && "pointer-coarse:hidden",
          )}
        >
          {props.footer}
        </div>
      </Show>
    </SidebarContext.Provider>
  )

  return (
    <>
      <div
        class="relative hidden shrink-0 md:block"
        style={{ width: `${props.collapsed ? RAIL : width()}px` }}
        onPointerEnter={() => props.collapsed && setPeek(true)}
        onPointerLeave={() => setPeek(false)}
        onFocusIn={() => props.collapsed && setPeek(true)}
        onFocusOut={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPeek(false)
        }}
      >
        {/* Not a navigation landmark itself: the views in it are (one named "Workspace", one a
            project's), and one around them would nest them. */}
        <aside
          id={id}
          aria-label={props.label}
          data-sidebar=""
          data-peek={props.collapsed && peek() ? "" : undefined}
          class={cx(
            "absolute inset-y-0 left-0 z-40 flex flex-col bg-surface",
            props.collapsed && peek() ? "ring-1 ring-line shadow-lg" : "border-e border-line",
          )}
          style={{ width: `${wide() ? width() : RAIL}px` }}
        >
          {panel(false)}
          <Show when={!props.collapsed && props.onWidthChange}>
            <div class="absolute inset-y-0 -right-1 z-50 flex">
              <ResizeHandle
                size={width()}
                min={200}
                max={480}
                onResize={(next) => props.onWidthChange?.(next)}
                edge="end"
                label={props.label}
                name={strings.resizeSidebar}
                controls={id}
                class="mx-0"
              />
            </div>
          </Show>
        </aside>
      </div>
      <Dialog.Root open={props.mobileOpen} onOpenChange={props.onMobileOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay class="fixed inset-0 z-50 bg-backdrop backdrop-motion md:hidden" />
          <Dialog.Content
            ref={(element: HTMLElement) => {
              drag.surface(element)
              closed.ref(element)
            }}
            onEscapeKeyDown={closed.onEscapeKeyDown}
            onCloseAutoFocus={returnFocus}
            aria-label={props.label}
            class={cx(
              "fixed inset-y-0 z-50 flex w-sidebar max-w-full flex-col bg-surface pb-(--safe-bottom) ring-1 ring-line shadow-lg outline-none md:hidden",
              props.mobileSide === "end" ? "right-0 drawer-motion-end" : "left-0 drawer-motion",
            )}
            onPointerDown={drag.onPointerDown}
            onPointerMove={drag.onPointerMove}
            onPointerUp={drag.onPointerUp}
            onPointerCancel={drag.onPointerCancel}
          >
            <Dialog.Title class="sr-only">{props.label}</Dialog.Title>
            <div class="flex min-h-0 flex-1 flex-col">{panel(true)}</div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )
}

/** The scroll area: 14 px sides, 12 px ends, a 24 px fade at both edges, a bar only on hover. */
export const SidebarContent = (props: { children: JSX.Element; class?: string }) => (
  <div class={cx("min-h-0 flex-1 overflow-y-auto px-3.5 py-3 scroll-quiet fade-y", props.class)}>
    {props.children}
  </div>
)

/** The 34 px "Quick search…" button under the header, with its shortcut. */
export const SidebarSearch = (props: { label: string; shortcut?: string; onClick: () => void }) => {
  const sidebar = useSidebar()
  return (
    <div class="px-3.5 pt-3">
      {/* A button that opens the palette, so it has a button's light edge, not a field's. In the rail it is a plain row. */}
      <Show
        when={sidebar.wide()}
        fallback={
          <button
            type="button"
            class={navRail}
            aria-label={props.label}
            onClick={() => props.onClick()}
          >
            <Search size={16} aria-hidden="true" class={navIcon} />
          </button>
        }
      >
        <button
          type="button"
          onClick={() => props.onClick()}
          class="flex h-8.5 w-full items-center gap-2 rounded-lg bg-surface px-2.5 text-sm text-fg-subtle ring-1 ring-inset ring-line hover:bg-tint pointer-coarse:min-h-11"
        >
          <Search size={16} aria-hidden="true" class="shrink-0" />
          <span class="min-w-0 flex-1 truncate text-start">{props.label}</span>
          <Show when={props.shortcut}>
            <kbd class={cx(kbd, "pointer-coarse:hidden")}>{props.shortcut}</kbd>
          </Show>
        </button>
      </Show>
    </div>
  )
}

/** A group of rows under a 13 px medium muted label. */
export const SidebarGroup = (props: { label?: string; children: JSX.Element; first?: boolean }) => {
  const sidebar = useSidebar()
  const id = createUniqueId()
  return (
    <div
      role="group"
      aria-labelledby={props.label ? id : undefined}
      class={props.first ? "pt-2" : "pt-4"}
    >
      <Show when={props.label}>
        <p
          id={id}
          class={cx("px-3 pb-2 text-sm font-medium text-fg-subtle", !sidebar.wide() && "sr-only")}
        >
          {props.label}
        </p>
      </Show>
      <ul class="flex flex-col gap-px">{props.children}</ul>
    </div>
  )
}

export type SidebarItemProps = {
  label: string
  icon?: Icon
  href?: string
  onClick?: () => void
  current?: boolean
  /** A count or a "New" mark at the end. */
  badge?: string | number
  /** What the badge means, read in its place ("12 unread"): a bare number says nothing heard. */
  badgeLabel?: string
  /** A dashed "New"/"Beta" pill instead of a count. */
  badgeDashed?: boolean
  /** Sub-rows: the row expands them below with a guide line. */
  children?: JSX.Element
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

/**
 * A 34 px row: 16 px icon, 12 px gap, 13 px medium label; `tint` on hover and when current. With
 * sub-rows and `href` the row is a link and a chevron at its end opens and closes them; with
 * sub-rows only, the whole row does.
 */
export const SidebarItem = (props: SidebarItemProps) => {
  const sidebar = useSidebar()
  const strings = useStrings()
  const subId = createUniqueId()
  const nested = () => props.children !== undefined
  // With the badge's meaning the row is named "Inbox 12 unread", the words as they show: a hidden span for it would be
  // read with a space before its comma.
  const name = () =>
    props.badge !== undefined && props.badgeLabel !== undefined
      ? `${props.label} ${props.badgeLabel}`
      : undefined
  const content = (chevron: boolean) => (
    <>
      <Show when={props.icon}>
        {(icon) => {
          const Glyph = icon()
          return (
            <span class="relative flex shrink-0">
              <Glyph size={16} aria-hidden="true" class={navIcon} />
              {/* The rail has no room for the count: a dot on the icon says there is one. */}
              <Show when={!sidebar.wide() && props.badge !== undefined && !props.badgeDashed}>
                <span
                  class="absolute -end-0.5 -top-0.5 size-1.5 rounded-full bg-accent ring-2 ring-surface forced-colors:bg-[CanvasText]"
                  aria-hidden="true"
                />
              </Show>
            </span>
          )
        }}
      </Show>
      <span
        dir="auto"
        class={cx("min-w-0 flex-1 truncate text-start", !sidebar.wide() && "sr-only")}
      >
        {props.label}
      </span>
      <Show when={sidebar.wide() && props.badge !== undefined}>
        {/* A space in the text, none on the screen: "Inbox 12", as the row is named. */}{" "}
        <Badge
          dashed={props.badgeDashed}
          class={props.badgeDashed ? undefined : "tabular-nums"}
          aria-hidden={props.badgeLabel === undefined ? undefined : "true"}
        >
          {props.badge}
        </Badge>
      </Show>
      <Show when={chevron && sidebar.wide() && nested()}>
        <ChevronRight
          size={16}
          aria-hidden="true"
          class={cx("shrink-0 opacity-40", props.open && "rotate-90")}
        />
      </Show>
    </>
  )
  const link = (withToggle: boolean) => (
    <a
      href={props.href}
      class={sidebar.wide() ? cx(navRow, withToggle && "pe-9") : navRail}
      aria-label={name()}
      aria-current={props.current ? "page" : undefined}
      onClick={() => props.onClick?.()}
    >
      {content(false)}
    </a>
  )
  return (
    <li>
      <Switch>
        <Match when={props.href !== undefined && !nested()}>{link(false)}</Match>
        <Match when={props.href !== undefined && nested()}>
          <div class="relative">
            {link(sidebar.wide())}
            <Show when={sidebar.wide()}>
              <button
                type="button"
                class="absolute end-1.5 top-1/2 flex size-6.5 -translate-y-1/2 items-center justify-center rounded-md text-fg-subtle hover:bg-fill hover:text-fg focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focus pointer-coarse:size-11"
                aria-label={
                  props.open
                    ? strings.collapseColumn(props.label)
                    : strings.expandColumn(props.label)
                }
                aria-expanded={props.open === true}
                aria-controls={props.open ? subId : undefined}
                onClick={() => props.onOpenChange?.(!props.open)}
              >
                <ChevronRight
                  size={16}
                  aria-hidden="true"
                  class={cx("shrink-0", props.open && "rotate-90")}
                />
              </button>
            </Show>
          </div>
        </Match>
        <Match when={true}>
          <button
            type="button"
            class={sidebar.wide() ? navRow : navRail}
            aria-label={name()}
            aria-current={props.current ? "page" : undefined}
            aria-expanded={nested() ? props.open === true : undefined}
            aria-controls={nested() && props.open && sidebar.wide() ? subId : undefined}
            onClick={() => (nested() ? props.onOpenChange?.(!props.open) : props.onClick?.())}
          >
            {content(true)}
          </button>
        </Match>
      </Switch>
      <Show when={nested() && props.open && sidebar.wide()}>
        <ul
          id={subId}
          class="relative mt-px flex flex-col gap-px ps-7 before:absolute before:inset-y-0 before:left-4.5 before:w-px before:bg-line"
        >
          {props.children}
        </ul>
      </Show>
    </li>
  )
}

/** A sub-row: 34 px, 13 px medium, no icon, under the guide line. */
export const SidebarSubItem = (props: {
  label: string
  /** Quieter text after the label: what tells it from a row of the same label. */
  hint?: string
  href: string
  current?: boolean
  onClick?: () => void
}) => (
  <li>
    <a
      href={props.href}
      class={navRow}
      aria-current={props.current ? "page" : undefined}
      onClick={() => props.onClick?.()}
    >
      <span dir="auto" class="min-w-0 flex-1 truncate text-start">
        {props.label}
      </span>
      <Show when={props.hint}>
        {(hint) => <bdi class="max-w-1/2 shrink-0 truncate text-xs text-fg-subtle">{hint()}</bdi>}
      </Show>
    </a>
  </li>
)

export const SidebarSeparator = () => <hr class="mx-3 my-3 border-line" />

/**
 * The "Back" row at the top of a sliding view, named "Back to <label>". With `href` it is a link
 * (the page the view was entered from), else a button.
 */
export const SidebarBack = (props: { label: string; href?: string; onClick?: () => void }) => {
  const strings = useStrings()
  const sidebar = useSidebar()
  const content = () => (
    <>
      <ArrowLeft size={16} aria-hidden="true" class={navIcon} />
      <span class={cx("min-w-0 flex-1 truncate text-start", !sidebar.wide() && "sr-only")}>
        {props.label}
      </span>
    </>
  )
  return (
    <Show
      when={props.href}
      fallback={
        <button
          type="button"
          class={cx(sidebar.wide() ? navRow : navRail, "mb-2 text-fg-subtle")}
          onClick={() => props.onClick?.()}
          aria-label={strings.backTo(props.label)}
        >
          {content()}
        </button>
      }
    >
      {(href) => (
        <a
          href={href()}
          class={cx(sidebar.wide() ? navRow : navRail, "mb-2 text-fg-subtle")}
          onClick={() => props.onClick?.()}
          aria-label={strings.backTo(props.label)}
        >
          {content()}
        </a>
      )}
    </Show>
  )
}

/**
 * Sliding views: entering an object (a project, admin) slides the sidebar to its own rows.
 * The incoming view slides 250 ms from the side it comes from; nothing animates with reduced motion.
 */
export const SidebarViews = (props: {
  view: string
  direction: "forward" | "back"
  children: JSX.Element
}) => (
  <div class="relative min-h-0 flex-1 overflow-hidden">
    <Show when={props.view} keyed>
      {(view) => (
        <div
          data-view={view}
          class={cx(
            "absolute inset-0 flex flex-col",
            props.direction === "forward" ? "animate-slide-in-end" : "animate-slide-in-start",
          )}
        >
          {props.children}
        </div>
      )}
    </Show>
  </div>
)

/** The footer's collapse button. */
export const SidebarCollapse = () => {
  const strings = useStrings()
  const sidebar = useSidebar()
  return (
    <button
      type="button"
      // Phones show the sidebar as a drawer, which has nothing to collapse to.
      class={cx(iconButton("ghost", "sm"), "text-fg-subtle hover:text-fg max-md:hidden")}
      aria-label={sidebar.collapsed() ? strings.expandSidebar : strings.collapseSidebar}
      aria-keyshortcuts="Control+\\"
      onClick={() => sidebar.toggle()}
    >
      <PanelLeft size={16} aria-hidden="true" />
    </button>
  )
}
