/** Classes shared by floating surfaces (menus, popovers, selects, preview cards). */
export const popupClass =
  "origin-(--transform-origin) rounded-lg bg-surface text-base text-fg shadow-lg ring-1 ring-line outline-none transition-[opacity,scale] data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0"

/** The dimmed layer behind modal dialogs, sheets and drawers. */
export const backdropClass =
  "fixed inset-0 z-50 bg-black/30 transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0 dark:bg-black/60"

/**
 * A list row without its disabled look: cmdk marks every item `data-disabled="false"`, so command
 * items style `data-[disabled=true]` instead of the bare attribute.
 */
export const rowClass =
  "relative flex min-h-8 cursor-default items-center gap-2 rounded-md px-2 py-1 text-base outline-none select-none data-highlighted:bg-tint max-md:min-h-11 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

/** A row in a menu or list popup; `data-highlighted` follows the keyboard and the pointer. */
export const itemClass = `${rowClass} data-disabled:pointer-events-none data-disabled:opacity-50`
