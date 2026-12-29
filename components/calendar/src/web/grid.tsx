/**
 * The calendar's board: a month of weeks, a time grid of one to seven days, or an agenda list.
 * One element (`data-calendar-board`) holds every view, so switching views or loading another
 * window never builds it again. A press on empty space creates, a press on an event moves it and
 * its lower edge resizes it (`drag.ts`); from the keyboard an event is a button: Enter opens it,
 * Alt+arrows move it, Alt+Shift+Up/Down change its end, Shift+F10 opens its menu.
 */
import { ContextMenu, type MenuEntry } from "@audit/kit/menu"
import { EmptyState } from "@audit/kit/empty"
import { Skeleton } from "@audit/kit/skeleton"
import {
  createMemo,
  createSignal,
  For,
  type JSX,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js"
import { wallAt } from "./dates.ts"
import { createCalendarDrag, type DragState } from "./drag.ts"
import { formatDay, formatHour, formatTime } from "./format.ts"
import type { Translate } from "./i18n.ts"
import {
  type CalendarEntry,
  layoutDay,
  layoutSpans,
  MINUTES_PER_DAY,
  newEventStart,
  instantAt,
  isWeekend,
  onDay,
  SNAP_MINUTES,
  snapMinute,
} from "./model.ts"
import type { CalendarView } from "./search.ts"

/** Height of an hour in the time grid, in pixels. */
const HOUR = 48
/** A line of an event's text (`--text-xs--line-height`), and a block's padding above and below. */
const LINE = 16
const BLOCK_PAD = 2
/** Bars a month cell shows before "+N more". */
const MONTH_LANES = 3
const LANE = 22
const MONTH_HEAD = 28

export interface EntryShift {
  readonly days: number
  readonly minutes: number
  /** The end moves, not the whole event. */
  readonly resize: boolean
}

export interface BoardProps {
  /** The calendars are known: until then the board is not built, only its place is kept. */
  readonly ready: boolean
  readonly view: CalendarView
  readonly days: ReadonlyArray<string>
  readonly entries: ReadonlyArray<CalendarEntry>
  readonly today: string
  readonly locale: string
  readonly timeZone: string
  readonly t: Translate
  /** New events may be made here. */
  readonly canCreate: boolean
  readonly canMove: (entry: CalendarEntry) => boolean
  readonly onCreate: (range: { start: Date; end: Date; allDay: boolean }) => void
  readonly onOpen: (entry: CalendarEntry) => void
  readonly onShift: (entry: CalendarEntry, shift: EntryShift) => void
  /** Opens one day (a day's number, "+N more"). */
  readonly onDay: (date: string) => void
  readonly menu: (entry: CalendarEntry) => ReadonlyArray<MenuEntry>
}

/** The words a screen reader says for an entry: its title and when. */
const entryLabel = (props: BoardProps, entry: CalendarEntry) => {
  if (entry.kind === "task") return `${entry.title}, ${props.t("due")}`
  if (entry.allDay) return `${entry.title}, ${props.t("allDay")}`
  return `${entry.title}, ${formatTime(entry.start, props.locale, props.timeZone)} – ${formatTime(entry.end, props.locale, props.timeZone)}`
}

/** Alt+arrows move a focused event; Alt+Shift+Up/Down change its end. */
const shiftKey = (event: KeyboardEvent, view: CalendarView): EntryShift | undefined => {
  if (!event.altKey || event.ctrlKey || event.metaKey) return undefined
  const timed = view === "week" || view === "day"
  switch (event.key) {
    case "ArrowUp":
      return timed ? { days: 0, minutes: -SNAP_MINUTES, resize: event.shiftKey } : undefined
    case "ArrowDown":
      return timed ? { days: 0, minutes: SNAP_MINUTES, resize: event.shiftKey } : undefined
    case "ArrowLeft":
      return event.shiftKey ? undefined : { days: -1, minutes: 0, resize: false }
    case "ArrowRight":
      return event.shiftKey ? undefined : { days: 1, minutes: 0, resize: false }
    default:
      return undefined
  }
}

const Chip = (props: {
  readonly board: BoardProps
  readonly entry: CalendarEntry
  readonly class: string
  readonly style?: JSX.CSSProperties
  /** Clicks open it (the agenda); in grids the drag decides, and only Enter or Space click. */
  readonly openOnClick?: boolean
  readonly resizable?: boolean
  readonly dragged?: boolean
  readonly children: JSX.Element
}) => (
  <button
    type="button"
    data-entry={props.entry.id}
    data-kind={props.entry.kind}
    data-dragged={props.dragged === true ? "" : undefined}
    class={props.class}
    style={{ "--cal-color": props.entry.color, ...props.style }}
    aria-label={entryLabel(props.board, props.entry)}
    onClick={(event) => {
      if (props.openOnClick === true || event.detail === 0) props.board.onOpen(props.entry)
    }}
    onKeyDown={(event) => {
      const shift = shiftKey(event, props.board.view)
      if (shift === undefined || !props.board.canMove(props.entry)) return
      event.preventDefault()
      props.board.onShift(props.entry, shift)
    }}
  >
    {props.children}
    <Show when={props.resizable === true && props.board.canMove(props.entry)}>
      <span data-resize class="cal-resize" aria-hidden="true" />
    </Show>
  </button>
)

/** Follows a drag's state as a signal. */
const useDrag = (
  board: () => BoardProps,
  locate: (x: number, y: number) => { day: number; minute: number },
  done: (state: DragState, entry: CalendarEntry | undefined) => void,
) => {
  const byId = createMemo(() => new Map(board().entries.map((entry) => [entry.id, entry])))
  const drag = createCalendarDrag({
    locate,
    onDone: (state) => {
      const entry = state.entryId === undefined ? undefined : byId().get(state.entryId)
      if (!state.moved) {
        if (entry !== undefined) board().onOpen(entry)
        else if (state.mode === "create") done(state, undefined)
        return
      }
      if (state.mode === "create" || entry !== undefined) done(state, entry)
    },
    canMove: (id) => {
      const entry = byId().get(id)
      return entry !== undefined && board().canMove(entry)
    },
  })
  const [state, setState] = createSignal(drag.state.get())
  onCleanup(drag.state.subscribe(() => setState(drag.state.get())))
  const handlers = {
    onPointerDown: drag.pointerDown,
    onPointerMove: drag.pointerMove,
    onPointerUp: drag.pointerUp,
    onPointerCancel: drag.pointerCancel,
  }
  return { state, handlers, byId }
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

/**
 * An event's title, then its time where the room allows: on the title's line when both fit, else on
 * the line after it; a line that would show only in part is not shown. `lines` is how many whole
 * lines the place has.
 */
const EntryText = (props: {
  readonly title: string
  readonly time?: string | undefined
  readonly lines: number
}) => (
  <span
    class="cal-chip-text"
    style={{ "--cal-lines": props.lines, "max-height": `${props.lines * LINE}px` }}
  >
    <span class="cal-chip-title" dir="auto">
      {props.title}
    </span>
    <Show when={props.time}>{(time) => <span class="cal-chip-time">{time()}</span>}</Show>
  </span>
)

const TimeGrid = (props: BoardProps) => {
  let scroller: HTMLDivElement | undefined
  let columns: HTMLDivElement | undefined
  const count = () => props.days.length
  const timed = createMemo(() => props.entries.filter((entry) => !entry.spansDays))
  const spanning = createMemo(() =>
    layoutSpans(
      props.entries.filter((entry) => entry.spansDays),
      props.days,
    ),
  )
  const lanes = () => spanning().reduce((most, placed) => Math.max(most, placed.lane + 1), 0)
  const perDay = createMemo(() =>
    props.days.map((day) => layoutDay(timed().filter((entry) => entry.startDate === day))),
  )
  const create = (dayIndex: number, from: number, to: number) => {
    const day = props.days[dayIndex]
    if (day === undefined) return
    const start = instantAt(day, from, props.timeZone)
    const end = instantAt(day, Math.min(MINUTES_PER_DAY, to), props.timeZone)
    if (start !== undefined && end !== undefined) props.onCreate({ start, end, allDay: false })
  }
  const { state, handlers } = useDrag(
    () => props,
    (x, y) => {
      const box = columns?.getBoundingClientRect()
      if (box === undefined) return { day: 0, minute: 0 }
      return {
        day: clamp(Math.floor(((x - box.left) / box.width) * count()), 0, count() - 1),
        minute: snapMinute(((y - box.top) / HOUR) * 60),
      }
    },
    (drag, entry) => {
      const days = drag.current.day - drag.origin.day
      const minutes = drag.current.minute - drag.origin.minute
      if (entry === undefined) {
        if (!props.canCreate) return
        if (!drag.moved) return create(drag.origin.day, drag.origin.minute, drag.origin.minute + 60)
        const low = Math.min(drag.origin.minute, drag.current.minute)
        const high = Math.max(drag.origin.minute, drag.current.minute) + SNAP_MINUTES
        return create(drag.origin.day, low, high)
      }
      if (days !== 0 || minutes !== 0) {
        props.onShift(entry, { days, minutes, resize: drag.mode === "resize" })
      }
    },
  )
  /** The outline of what a drag makes or where it puts an event. */
  const ghost = createMemo(() => {
    const drag = state()
    if (drag === null || !drag.moved) return null
    if (drag.mode === "create") {
      const low = Math.min(drag.origin.minute, drag.current.minute)
      const high = Math.max(drag.origin.minute, drag.current.minute) + SNAP_MINUTES
      return { day: drag.origin.day, from: low, to: high }
    }
    const entry = props.entries.find((candidate) => candidate.id === drag.entryId)
    if (entry === undefined) return null
    const minutes = drag.current.minute - drag.origin.minute
    const day = props.days.indexOf(entry.startDate) + drag.current.day - drag.origin.day
    return drag.mode === "resize"
      ? {
          day: props.days.indexOf(entry.startDate),
          from: entry.startMinute,
          to: Math.max(entry.startMinute + SNAP_MINUTES, entry.endMinute + minutes),
        }
      : { day, from: entry.startMinute + minutes, to: entry.endMinute + minutes }
  })
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 60_000)
  onCleanup(() => clearInterval(timer))
  const nowMinute = () => {
    const wall = wallAt(now(), props.timeZone)
    return wall.hour * 60 + wall.minute
  }
  onMount(() => {
    // Mornings in view: the hours before 7 are rarely used. Its label shows whole above its line.
    if (scroller !== undefined) scroller.scrollTop = 7 * HOUR - LINE / 2
  })
  const hours = Array.from({ length: 24 }, (_, hour) => hour)
  const columnsStyle = () => ({ "grid-template-columns": `repeat(${count()}, minmax(0, 1fr))` })
  return (
    <div class="cal-time" data-days={count()}>
      <div class="cal-time-head">
        <div class="cal-gutter" />
        <div class="cal-columns" style={columnsStyle()}>
          <For each={props.days}>
            {(day) => (
              <button
                type="button"
                class="cal-dayhead"
                data-today={day === props.today ? "" : undefined}
                data-weekend={isWeekend(day) ? "" : undefined}
                aria-current={day === props.today ? "date" : undefined}
                aria-label={formatDay(day, props.locale)}
                onClick={() => props.onDay(day)}
              >
                <span class="cal-dayhead-name">{formatDay(day, props.locale, "weekday")}</span>
                <span class="cal-dayhead-number">{formatDay(day, props.locale, "number")}</span>
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="cal-allday">
        <div class="cal-gutter cal-allday-label">{props.t("allDay")}</div>
        <div
          class="cal-allday-row"
          style={{ ...columnsStyle(), height: `${Math.max(1, lanes()) * LANE + 4}px` }}
        >
          <For each={props.days}>
            {(day) => (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a pointer shortcut; New event and the c key do the same
              <div
                class="cal-allday-cell"
                data-weekend={isWeekend(day) ? "" : undefined}
                onClick={(event) => {
                  if (!props.canCreate || event.target !== event.currentTarget) return
                  const start = new Date(`${day}T00:00:00Z`)
                  props.onCreate({ start, end: start, allDay: true })
                }}
              />
            )}
          </For>
          <For each={spanning()}>
            {(placed) => (
              <Chip
                board={props}
                entry={placed.entry}
                openOnClick
                class="cal-chip cal-bar"
                style={{
                  top: `${placed.lane * LANE + 2}px`,
                  "inset-inline-start": `${(placed.column / count()) * 100}%`,
                  width: `${(placed.span / count()) * 100}%`,
                }}
              >
                <EntryText title={placed.entry.title} lines={1} />
              </Chip>
            )}
          </For>
        </div>
      </div>
      <div class="cal-time-body" ref={(element) => (scroller = element)}>
        <div class="cal-hours" aria-hidden="true">
          <For each={hours}>
            {(hour) => (
              <div class="cal-hour">
                <Show when={hour > 0}>
                  <span>{formatHour(hour, props.locale)}</span>
                </Show>
              </div>
            )}
          </For>
        </div>
        <div
          class="cal-columns cal-slots"
          ref={(element) => (columns = element)}
          style={{ ...columnsStyle(), height: `${24 * HOUR}px` }}
          {...handlers}
        >
          <For each={props.days}>
            {(day, index) => (
              <div
                class="cal-column"
                data-today={day === props.today ? "" : undefined}
                data-weekend={isWeekend(day) ? "" : undefined}
              >
                <For each={perDay()[index()]}>
                  {(placed) => {
                    const height = () =>
                      Math.max(
                        LINE + 2 * BLOCK_PAD,
                        ((placed.entry.endMinute - placed.entry.startMinute) / 60) * HOUR - 2,
                      )
                    return (
                      <Chip
                        board={props}
                        entry={placed.entry}
                        resizable
                        dragged={state()?.moved === true && state()?.entryId === placed.entry.id}
                        class="cal-chip cal-block"
                        style={{
                          top: `${(placed.entry.startMinute / 60) * HOUR}px`,
                          height: `${height()}px`,
                          "inset-inline-start": `${(placed.column / placed.columns) * 100}%`,
                          width: `${(placed.span / placed.columns) * 100}%`,
                          // Later columns lie over the earlier ones they overlap.
                          "z-index": placed.column + 1,
                        }}
                      >
                        <EntryText
                          title={placed.entry.title}
                          time={formatTime(placed.entry.start, props.locale, props.timeZone)}
                          lines={Math.max(1, Math.floor((height() - 2 * BLOCK_PAD) / LINE))}
                        />
                      </Chip>
                    )
                  }}
                </For>
                <Show when={day === props.today}>
                  <div class="cal-now" style={{ top: `${(nowMinute() / 60) * HOUR}px` }} />
                </Show>
                <Show when={ghost()?.day === index() ? ghost() : null}>
                  {(shown) => (
                    <div
                      class="cal-ghost"
                      style={{
                        top: `${(shown().from / 60) * HOUR}px`,
                        height: `${((shown().to - shown().from) / 60) * HOUR}px`,
                      }}
                    />
                  )}
                </Show>
              </div>
            )}
          </For>
        </div>
      </div>
    </div>
  )
}

const MonthGrid = (props: BoardProps) => {
  let grid: HTMLDivElement | undefined
  const weeks = createMemo(() =>
    Array.from({ length: Math.ceil(props.days.length / 7) }, (_, week) =>
      props.days.slice(week * 7, week * 7 + 7),
    ),
  )
  const month = () => props.days[10]?.slice(0, 7) ?? ""
  const placed = createMemo(() => weeks().map((week) => layoutSpans(props.entries, week)))
  /** Bars beyond the lanes a cell shows, per day. */
  const hidden = createMemo(() => {
    const counts = new Map<string, number>()
    for (const [week, bars] of placed().entries()) {
      for (const bar of bars) {
        if (bar.lane < MONTH_LANES) continue
        for (let offset = 0; offset < bar.span; offset++) {
          const day = weeks()[week]?.[bar.column + offset]
          if (day !== undefined) counts.set(day, (counts.get(day) ?? 0) + 1)
        }
      }
    }
    return counts
  })
  const { handlers } = useDrag(
    () => props,
    (x, y) => {
      const box = grid?.getBoundingClientRect()
      if (box === undefined) return { day: 0, minute: 0 }
      const rows = weeks().length
      const row = clamp(Math.floor(((y - box.top) / box.height) * rows), 0, rows - 1)
      const column = clamp(Math.floor(((x - box.left) / box.width) * 7), 0, 6)
      return { day: row * 7 + column, minute: 0 }
    },
    (drag, entry) => {
      if (entry !== undefined) {
        const days = drag.current.day - drag.origin.day
        if (days !== 0) props.onShift(entry, { days, minutes: 0, resize: false })
        return
      }
      if (!props.canCreate) return
      const first = props.days[Math.min(drag.origin.day, drag.current.day)]
      const last = props.days[Math.max(drag.origin.day, drag.current.day)]
      if (first === undefined || last === undefined) return
      if (!drag.moved) {
        const start = newEventStart(first, Date.now(), props.timeZone)
        return props.onCreate({ start, end: new Date(start.getTime() + 3_600_000), allDay: false })
      }
      props.onCreate({
        start: new Date(`${first}T00:00:00Z`),
        end: new Date(`${last}T00:00:00Z`),
        allDay: true,
      })
    },
  )
  return (
    <div class="cal-month">
      <div class="cal-month-head" aria-hidden="true">
        <For each={weeks()[0] ?? []}>
          {(day) => (
            <div class="cal-weekday" data-weekend={isWeekend(day) ? "" : undefined}>
              {formatDay(day, props.locale, "weekday")}
            </div>
          )}
        </For>
      </div>
      <div class="cal-weeks" ref={(element) => (grid = element)} {...handlers}>
        <For each={weeks()}>
          {(week, index) => (
            <div class="cal-week">
              <For each={week}>
                {(day) => (
                  <div
                    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a day of the month, named for screen readers
                    role="group"
                    aria-label={formatDay(day, props.locale)}
                    class="cal-cell"
                    data-outside={day.slice(0, 7) === month() ? undefined : ""}
                    data-today={day === props.today ? "" : undefined}
                    data-weekend={isWeekend(day) ? "" : undefined}
                  >
                    <button
                      type="button"
                      class="cal-daynum"
                      aria-current={day === props.today ? "date" : undefined}
                      aria-label={formatDay(day, props.locale)}
                      onClick={() => props.onDay(day)}
                    >
                      {formatDay(day, props.locale, "number")}
                    </button>
                    <Show when={hidden().get(day)}>
                      {(count) => (
                        <button
                          type="button"
                          class="cal-more"
                          aria-label={props.t("moreCount", { count: count() })}
                          onClick={() => props.onDay(day)}
                        >
                          <span class="cal-more-long">
                            {props.t("moreCount", { count: count() })}
                          </span>
                          <span class="cal-more-short">+{count()}</span>
                        </button>
                      )}
                    </Show>
                  </div>
                )}
              </For>
              <For each={placed()[index()]?.filter((bar) => bar.lane < MONTH_LANES)}>
                {(bar) => (
                  <Chip
                    board={props}
                    entry={bar.entry}
                    class="cal-chip cal-bar"
                    style={{
                      top: `${MONTH_HEAD + bar.lane * LANE}px`,
                      "inset-inline-start": `${(bar.column / 7) * 100}%`,
                      width: `${(bar.span / 7) * 100}%`,
                    }}
                  >
                    <Show when={!bar.entry.allDay && !bar.entry.spansDays}>
                      <span class="cal-dot" aria-hidden="true" />
                    </Show>
                    <EntryText
                      title={bar.entry.title}
                      time={
                        bar.entry.allDay || bar.entry.spansDays
                          ? undefined
                          : formatTime(bar.entry.start, props.locale, props.timeZone)
                      }
                      lines={1}
                    />
                  </Chip>
                )}
              </For>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}

const Agenda = (props: BoardProps) => {
  const days = createMemo(() =>
    props.days
      .map((day) => ({
        day,
        entries: props.entries
          .filter((entry) => onDay(entry, day))
          .toSorted(
            (a, b) =>
              Number(!a.spansDays) - Number(!b.spansDays) || a.start.getTime() - b.start.getTime(),
          ),
      }))
      .filter((group) => group.entries.length > 0),
  )
  return (
    <div class="cal-agenda">
      <Show
        when={days().length > 0}
        fallback={
          <EmptyState
            title={props.t("noEvents")}
            description={props.t("noEventsDescription")}
            size="sm"
          />
        }
      >
        <For each={days()}>
          {(group) => (
            <section class="cal-agenda-day" aria-label={formatDay(group.day, props.locale)}>
              <h3 class="cal-agenda-date" data-today={group.day === props.today ? "" : undefined}>
                <span class="cal-agenda-number">
                  {formatDay(group.day, props.locale, "number")}
                </span>
                <span>{formatDay(group.day, props.locale, "short")}</span>
              </h3>
              <ul class="cal-agenda-list">
                <For each={group.entries}>
                  {(entry) => (
                    <li>
                      <Chip board={props} entry={entry} openOnClick class="cal-agenda-row">
                        <span class="cal-dot" aria-hidden="true" />
                        <span class="cal-agenda-time">
                          {entry.spansDays
                            ? entry.kind === "task"
                              ? props.t("due")
                              : props.t("allDay")
                            : `${formatTime(entry.start, props.locale, props.timeZone)} – ${formatTime(entry.end, props.locale, props.timeZone)}`}
                        </span>
                        <span class="cal-agenda-title">{entry.title}</span>
                        <Show when={entry.location !== ""}>
                          <span class="cal-agenda-place">{entry.location}</span>
                        </Show>
                      </Chip>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          )}
        </For>
      </Show>
    </div>
  )
}

/** The board of `view`, its entries' menu on right click, long press or Shift+F10. */
export const Board = (props: BoardProps) => {
  const [menuFor, setMenuFor] = createSignal<CalendarEntry>()
  const byId = createMemo(() => new Map(props.entries.map((entry) => [entry.id, entry])))
  return (
    <ContextMenu
      label={menuFor()?.title ?? ""}
      entries={(() => {
        const entry = menuFor()
        return entry === undefined ? [] : props.menu(entry)
      })()}
      accepts={(target) => {
        const id = target.closest<HTMLElement>("[data-entry]")?.dataset["entry"]
        const entry = id === undefined ? undefined : byId().get(id)
        setMenuFor(entry)
        return entry !== undefined && props.menu(entry).length > 0
      }}
      class="cal-board-area"
    >
      <Show when={props.ready} fallback={<Skeleton class="cal-board-skeleton" />}>
        <div data-calendar-board class="cal-board" data-view={props.view}>
          <Switch>
            <Match when={props.view === "month"}>
              <MonthGrid {...props} />
            </Match>
            <Match when={props.view === "agenda"}>
              <Agenda {...props} />
            </Match>
            <Match when={true}>
              <TimeGrid {...props} />
            </Match>
          </Switch>
        </div>
      </Show>
    </ContextMenu>
  )
}
