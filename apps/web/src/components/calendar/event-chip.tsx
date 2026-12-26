import type { CSSProperties } from "react"
import { CircleCheck, Repeat } from "lucide-react"
import { EntityContextMenu } from "../actions/entity-menu.tsx"
import type { EntityTarget } from "../actions/types.ts"
import type { CalendarEntry } from "@audit/web-core/calendar/model"

/**
 * Chip colours from the calendar colour (`--event`): a tint of it over the surface for the fill and
 * the full colour for the edge. Text uses the strong foreground, so it keeps its contrast whatever
 * the calendar colour, in both themes.
 */
const FILLED =
  "bg-[color-mix(in_oklab,var(--event)_16%,var(--surface))] text-fg-strong hover:bg-[color-mix(in_oklab,var(--event)_24%,var(--surface))] dark:bg-[color-mix(in_oklab,var(--event)_30%,var(--surface))] dark:hover:bg-[color-mix(in_oklab,var(--event)_40%,var(--surface))]"

export const eventStyle = (color: string): CSSProperties => ({ "--event": color }) as CSSProperties

export interface ChipProps {
  readonly entry: CalendarEntry
  readonly label: string
  /** Shown before the title, e.g. the start time on month and all-day rows. */
  readonly time?: string | undefined
  /** `block`: a box in the time grid. `bar`: one line in a row of days. `dot`: a timed entry on a month day. */
  readonly variant: "block" | "bar" | "dot"
  readonly target: EntityTarget | undefined
  readonly dimmed?: boolean
  readonly className?: string
  readonly style?: CSSProperties
  readonly onOpen: (entry: CalendarEntry, anchor: HTMLElement) => void
  /** The bottom handle of a block, to change its end. */
  readonly resizable?: boolean
  /** Lines the title of a block may take before it is cut. */
  readonly titleLines?: 1 | 2
}

/**
 * One entry on the calendar: a button that opens it (Enter or Space too), with the event's context
 * menu. Pointer drags are handled by the grid around it through the `data-entry` attribute.
 */
export function EventChip({
  entry,
  label,
  time,
  variant,
  target,
  dimmed = false,
  className,
  style,
  onOpen,
  resizable = false,
  titleLines = 2,
}: ChipProps) {
  const task = entry.kind === "task"
  const recurring = entry.occurrence?.rrule !== null && entry.occurrence?.rrule !== undefined
  const shape =
    variant === "block"
      ? `flex-col items-stretch rounded-md border-s-[3px] px-1.5 py-1 ${FILLED}`
      : variant === "bar"
        ? `h-6 items-center gap-1 rounded-md border-s-[3px] px-1.5 ${task ? "bg-recessed text-fg hover:bg-tint" : FILLED}`
        : "h-6 items-center gap-1.5 rounded-md px-1.5 text-fg hover:bg-tint"
  const chip = (
    <button
      type="button"
      aria-label={label}
      data-entry={entry.id}
      onClick={(event) => {
        // Pointer clicks open from the grid (it tells a click from a drag); keys and assistive tech land here.
        if (event.detail === 0) onOpen(entry, event.currentTarget)
      }}
      style={{ ...eventStyle(entry.color), ...style }}
      className={`group/chip @container flex min-w-0 cursor-pointer text-start overflow-hidden border-(--event) text-xs leading-tight outline-none select-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-surface ${shape} ${dimmed ? "opacity-40" : ""} ${className ?? ""}`}
    >
      {variant === "dot" && (
        <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-(--event)" />
      )}
      {task && variant !== "block" && (
        <CircleCheck aria-hidden="true" className="size-3 shrink-0 text-fg-muted" />
      )}
      {variant === "block" ? (
        <>
          <span
            className={`font-medium break-words ${titleLines === 1 ? "line-clamp-1" : "line-clamp-2"}`}
          >
            {entry.title}
          </span>
          {time !== undefined && (
            <span className="truncate text-[11px] text-fg-muted tabular-nums">{time}</span>
          )}
          {entry.location !== "" && (
            <span className="truncate text-[11px] text-fg-muted">{entry.location}</span>
          )}
        </>
      ) : (
        <>
          {/* A narrow chip (a crowded month, a zoomed page) keeps its room for the title. */}
          {time !== undefined && (
            <span className="shrink-0 text-fg-muted tabular-nums @max-[6rem]:hidden">{time}</span>
          )}
          <span className="min-w-0 truncate font-medium">{entry.title}</span>
          {recurring && (
            <Repeat
              aria-hidden="true"
              className="ms-auto size-3 shrink-0 text-fg-muted @max-[5rem]:hidden"
            />
          )}
        </>
      )}
      {resizable && (
        <span
          aria-hidden="true"
          data-resize=""
          className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize"
        />
      )}
    </button>
  )
  return target === undefined ? chip : <EntityContextMenu target={target}>{chip}</EntityContextMenu>
}
