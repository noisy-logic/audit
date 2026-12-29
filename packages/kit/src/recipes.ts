/**
 * The kit's recipes: one source for every repeated look. Components build their classes from these
 * and the app reuses them for its own surfaces, so a button, a menu item or a card looks the same
 * wherever it appears. Values follow the dashboard spec (agent://ResearchDash section 2).
 */

export type ClassValue = string | false | null | undefined

/** Joins class names, skipping empty ones. */
export const cx = (...values: ReadonlyArray<ClassValue>) => values.filter(Boolean).join(" ")

/** Control sizes: 20, 26, 36 and 40 px. */
export type Size = "xs" | "sm" | "base" | "lg"

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "outline"
  | "destructive"
  | "secondary-destructive"

// Under a coarse pointer every control is at least 44 px tall (and wide when it is an icon).
const coarse = "pointer-coarse:min-h-11"
const coarseSquare = "pointer-coarse:min-h-11 pointer-coarse:min-w-11"

const buttonSizes: Record<Size, string> = {
  xs: "h-5 gap-1 rounded-sm px-1.5 text-xs",
  sm: "h-6.5 gap-1 rounded-md px-2 text-xs",
  base: "h-9 gap-1.5 rounded-lg px-3 text-base",
  lg: "h-10 gap-2 rounded-lg px-4 text-base",
}

const iconSizes: Record<Size, string> = {
  xs: "size-5 rounded-sm",
  sm: "size-6.5 rounded-md",
  base: "size-9 rounded-lg",
  lg: "size-10 rounded-lg",
}

/** Icon size inside a control of each size. */
export const iconSize: Record<Size, number> = { xs: 12, sm: 14, base: 16, lg: 16 }

const buttonVariants: Record<ButtonVariant, string> = {
  primary: "btn-primary font-medium",
  secondary: "bg-surface text-fg font-medium ring-1 ring-line shadow-xs hover:bg-tint",
  ghost: "text-fg hover:bg-tint",
  outline: "text-fg font-medium ring-1 ring-line hover:bg-tint",
  destructive: "btn-danger font-medium",
  "secondary-destructive":
    "bg-surface text-danger font-medium ring-1 ring-line shadow-xs hover:bg-danger-tint",
}

const press =
  "relative inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap " +
  "transition-transform active:scale-98 disabled:pointer-events-none disabled:opacity-50 " +
  "aria-disabled:pointer-events-none aria-disabled:opacity-50 " +
  // A button at work is blocked, not off: it keeps its full colour.
  "disabled:aria-busy:opacity-100"

export const button = (variant: ButtonVariant = "secondary", size: Size = "base") =>
  cx(press, buttonSizes[size], buttonVariants[variant], coarse)

export const iconButton = (variant: ButtonVariant = "ghost", size: Size = "base") =>
  cx(press, iconSizes[size], buttonVariants[variant], coarseSquare)

/** Text links: the accent, underlined on hover. */
export const link =
  "rounded-sm text-link font-medium underline-offset-2 hover:underline decoration-1"

/**
 * A value edited in place (a title, a tag input, a column name, a property row): no edge at rest,
 * `tint` under the pointer, white with the 1.5 px focus ring while edited, the danger ring while
 * invalid. Add the size and padding; `field("row")` is built on it.
 */
export const quietField = "field-quiet rounded-lg"

/** Field shell: 36 px (26 px inside cards), 8 px radius, white, the 3:1 ring. */
export const field = (size: "sm" | "base" | "row" = "base") =>
  cx(
    "flex w-full min-w-0 items-center text-fg",
    // A property row's value: 34 px, the edge only under the pointer or with focus.
    size === "row" ? quietField : "bg-surface field-ring",
    size === "base"
      ? "h-9 gap-2 rounded-lg px-3 text-base"
      : size === "row"
        ? "h-8.5 gap-2 px-2.5 text-base"
        : "h-6.5 gap-1.5 rounded-md px-2 text-sm",
    // Disabled: half opacity (also Kobalte triggers, which carry `data-disabled`). Read only: the
    // `elevated` fill, so it reads as a value, not an input.
    "has-disabled:opacity-50 aria-disabled:opacity-50 data-disabled:opacity-50 disabled:opacity-50 has-[[readonly]]:bg-elevated data-readonly:bg-elevated",
    coarse,
  )

/** The bare input inside a field shell. */
export const fieldInput =
  "h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-placeholder disabled:cursor-not-allowed"

export const label = "text-base font-medium text-fg"
export const help = "text-sm text-fg-subtle"
export const errorText = "text-sm text-danger"

/** A property row: its label on the left (13 px, muted), the value on the right, 34 px high. */
export const row = {
  root: "flex min-w-0 flex-row items-center gap-3",
  label: "w-28 shrink-0 text-sm text-fg-subtle",
}

/** Popups: menus, selects, popovers, the switcher. */
export const popup =
  "z-50 min-w-menu overflow-hidden rounded-lg bg-surface p-1.5 text-base text-fg ring-1 ring-line shadow-lg outline-none popup-motion"

/** An item in a menu, listbox or palette: 34 px like a sidebar or property row, taller with a second line. */
export const item = cx(
  "relative flex w-full cursor-default select-none items-center gap-2 rounded-md px-2 py-1 min-h-8.5 text-start text-base outline-none",
  "hover:bg-tint data-highlighted:bg-tint focus-inset data-disabled:pointer-events-none data-disabled:opacity-50",
  coarse,
)

export const groupLabel = "px-2 pt-2 pb-1 text-xs font-semibold text-fg-subtle"
export const separator = "-mx-1.5 my-1.5 h-px bg-hairline"
/** A key hint at the end of an item; hidden on touch, where nobody has the keys. */
export const shortcut = "ms-auto ps-4 text-xs text-fg-subtle pointer-coarse:hidden"

/** Layered card: an `elevated` tray holding a white panel. */
export const layer = {
  tray: "rounded-lg bg-elevated ring-1 ring-hairline",
  header:
    "flex min-h-10 flex-wrap items-center gap-x-2 gap-y-0.5 px-4 py-2 text-base font-medium text-fg-subtle",
  panel: "rounded-lg bg-surface ring-1 ring-fill",
}

/** A single card: white with a `line` ring and the smallest shadow. */
export const card = "rounded-lg bg-surface ring-1 ring-line shadow-xs"

export type Tone = "neutral" | "info" | "success" | "warning" | "danger"

const tones: Record<Tone, string> = {
  neutral: "bg-tint text-fg ring-1 ring-inset ring-line",
  info: "bg-info-tint text-info",
  success: "bg-success-tint text-success",
  warning: "bg-warning-tint text-warning",
  danger: "bg-danger-tint text-danger",
}

export const badge = (tone: Tone = "neutral") =>
  cx(
    "inline-flex h-5 max-w-full min-w-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-xs font-medium",
    tones[tone],
  )

/** The dashed pill of "+ Filter" and of sidebar "New" badges. */
export const dashedPill =
  "inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-control px-2 text-xs font-medium text-fg-subtle"

export const dotTones: Record<Tone, string> = {
  neutral: "bg-fg-placeholder",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
}

const navStates = "hover:bg-tint aria-[current=page]:bg-tint data-active:bg-tint focus-inset"

/** Sidebar and tree rows: 34 px, 13 px medium, `tint` on hover and when current. */
export const navRow = cx(
  "group/nav flex h-8.5 w-full min-w-0 items-center gap-3 rounded-lg px-3 text-sm font-medium text-fg outline-none",
  navStates,
  coarse,
)

/** A row of the collapsed sidebar rail: its icon in a 34 px square (44 px on touch). */
export const navRail = cx(
  "group/nav flex size-8.5 shrink-0 items-center justify-center rounded-lg text-sm font-medium text-fg outline-none",
  navStates,
  coarseSquare,
)

/** Icons in nav rows: muted, the current row's in the text colour. */
export const navIcon =
  "shrink-0 text-fg-subtle group-aria-[current=page]/nav:text-fg group-data-active/nav:text-fg"

const segmentedTrack =
  "inline-flex max-w-full items-center pointer-coarse:h-auto gap-0.5 rounded-lg bg-recessed p-0.5"
const segmentedOption = cx(
  "inline-flex w-full cursor-default select-none items-center justify-center whitespace-nowrap rounded-md text-fg-subtle",
  "hover:text-fg peer-data-checked:bg-surface peer-data-checked:font-medium peer-data-checked:text-fg peer-data-checked:ring-1 peer-data-checked:ring-line peer-data-checked:shadow-xs",
  "peer-focus-visible:outline-2 peer-focus-visible:outline-solid peer-focus-visible:outline-focus",
  coarseSquare,
)

/** Segmented control: a `recessed` track, the chosen item white with a ring. */
export const segmented = {
  track: cx(segmentedTrack, "h-9"),
  /** The track of a small control (a side pane's): as tall as its options, small buttons. */
  trackSm: segmentedTrack,
  /** A tab button (segmented tabs). */
  item: cx(
    "inline-flex h-8 shrink-0 cursor-default select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-base text-fg-subtle outline-none",
    "hover:text-fg data-selected:bg-surface data-selected:font-medium data-selected:text-fg data-selected:ring-1 data-selected:ring-line data-selected:shadow-xs",
    "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focus data-disabled:opacity-50",
    coarseSquare,
  ),
  /**
   * An option's visible label (segmented control). The radio input before it is visually hidden,
   * so the label draws the chosen state and the keyboard ring from the input (`peer`).
   */
  option: cx(segmentedOption, "h-8 gap-1.5 px-3 text-base"),
  optionSm: cx(segmentedOption, "h-6.5 gap-1 px-2 text-xs"),
}

/** Underline tabs: 30 px, muted until chosen, a 2 px accent indicator, `hairline` rule. */
export const underline = {
  list: "relative flex items-center gap-4 overflow-x-auto border-b border-hairline",
  item: cx(
    "relative inline-flex h-7.5 shrink-0 cursor-default select-none items-center gap-1.5 whitespace-nowrap text-base text-fg-subtle outline-none",
    "hover:text-fg data-selected:font-medium data-selected:text-fg focus-inset rounded-sm data-disabled:opacity-50 pointer-coarse:min-w-11 justify-center",
    coarse,
  ),
  indicator: "absolute -bottom-px h-0.5 bg-accent",
}

/** Page padding and title per the directory layout. */
export const page = {
  /** Padding of every page; add one width: `directory`, `settings` or `form`. */
  frame: "w-full px-6 py-6 md:px-8 md:py-8 lg:px-10 lg:py-9",
  directory: "max-w-page",
  settings: "max-w-settings",
  form: "max-w-form",
  title: "text-3xl font-semibold text-fg-strong",
  /** The title of a compact header (a board), on its 36 px row. */
  compactTitle: "text-lg font-semibold text-fg-strong",
  description: "text-lg text-fg-subtle",
}

/** Kbd keys: 20 px, mono, `line` ring. */
export const kbd =
  "inline-flex h-5 min-w-5 items-center justify-center rounded-sm bg-surface px-1 font-mono text-xs text-fg-subtle ring-1 ring-inset ring-line"
