/**
 * The calendar's board: a month of weeks, a time grid of one to seven days, or an agenda list.
 * One element (`data-calendar-board`) holds every view; the day and the week each build their own
 * time grid, so a grid never keeps the columns of the other. A press on empty space creates, a
 * press on an event moves it and its lower edge resizes it (`drag.ts`). From the keyboard the board
 * is one Tab stop: the arrows move between what it shows (`nav.ts`), Enter opens, Alt+arrows move
 * an event, Alt+Shift+Up/Down change its end, Shift+F10 opens its menu.
 *
 * The all-day row and a month's day show three lanes, then "+N more"; the tasks due on one day
 * fold into one chip ("12 due"). Both open that day's list, so the hours always stay in view.
 */
import { Scoped } from "@audit/component-sdk/web/solid"
import { EachById } from "@audit/kit/each-by-id"
import { ContextMenu, type MenuEntry } from "@audit/kit/menu"
import { EmptyState } from "@audit/kit/empty"
import { Popover } from "@audit/kit/popover"
import { Skeleton } from "@audit/kit/skeleton"
import { ChevronDown } from "lucide-solid"
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  Match,
  mergeProps,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js"
import { wallAt } from "./dates.ts"
import { createCalendarDrag, type DragState } from "./drag.ts"
import { formatDay, formatDayHead, formatHour, formatTime, formatTimeRange } from "./format.ts"
import type { Translate } from "./i18n.ts"
import {
  type CalendarEntry,
  type PlacedSpan,
  daySegment,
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
import { stepBox } from "./nav.ts"
import type { CalendarView } from "./search.ts"

/** Height of an hour in the time grid, in pixels. */
const HOUR = 48
/** A line of an event's text (`--text-xs--line-height`), and a block's padding above and below. */
const LINE = 16
const BLOCK_PAD = 2
/** Bars a month cell and a day of the all-day row show before "+N more". */
const LANES = 3

export interface EntryShift {
  readonly days: number
  readonly minutes: number
  /** The end moves, not the whole event. */
  readonly resize: boolean
  /** Asked from the keyboard: focus comes back to the event where it lands. */
  readonly keyboard?: boolean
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
  /** Opens one day (a day's heading, a month's "+N more"). */
  readonly onDay: (date: string) => void
  readonly menu: (entry: CalendarEntry) => ReadonlyArray<MenuEntry>
}

/** The board's parts that hand out the hints its entries point to. */
interface BoardContext extends BoardProps {
  /** Id of the words that say how Alt+arrows move an event. */
  readonly moveHint: string
}

/** A day's tasks folded into one row: "62 tasks due". */
const dueText = (t: Translate, count: number) =>
  count === 1 ? t("dueOne") : t("dueCount", { count })

/** An entry's time as a list row shows it: its hours, "All day" or "due". */
const rowTime = (props: BoardProps, entry: CalendarEntry) =>
  entry.spansDays
    ? entry.kind === "event"
      ? props.t("allDay")
      : props.t("due")
    : formatTimeRange(entry.start, entry.end, props.locale, props.timeZone)

/**
 * The words a screen reader says for an entry: first what is on screen, in its order (voice
 * control users say those), then the rest: its times and its day, which nothing around it names.
 * In a list (`row`) the time comes first, as the row shows it.
 */
const entryLabel = (props: BoardProps, entry: CalendarEntry, row: boolean) => {
  const day =
    entry.startDate === entry.endDate
      ? formatDay(entry.startDate, props.locale)
      : `${formatDay(entry.startDate, props.locale)} – ${formatDay(entry.endDate, props.locale)}`
  const extra = entry.task?.ref ?? (entry.location === "" ? undefined : entry.location)
  const parts = row
    ? [rowTime(props, entry), entry.title, extra, day]
    : entry.kind !== "event"
      ? [entry.title, entry.task?.ref, props.t("dueOn", { day })]
      : entry.allDay
        ? [entry.title, props.t("allDay"), day]
        : [
            // As it is written on the event: who says what they see finds it by its name.
            `${formatTime(entry.start, props.locale, props.timeZone)} ${entry.title}`,
            rowTime(props, entry),
            day,
          ]
  return parts.filter((part) => part !== undefined && part !== "").join(", ")
}

const step = (days: number, minutes: number, resize = false): EntryShift => ({
  days,
  minutes,
  resize,
  keyboard: true,
})

/** Alt+arrows move a focused event; Alt+Shift+Up/Down change its end. */
const shiftKey = (event: KeyboardEvent, view: CalendarView): EntryShift | undefined => {
  if (!event.altKey || event.ctrlKey || event.metaKey) return undefined
  const timed = view === "week" || view === "day"
  switch (event.key) {
    case "ArrowUp":
      return timed ? step(0, -SNAP_MINUTES, event.shiftKey) : undefined
    case "ArrowDown":
      return timed ? step(0, SNAP_MINUTES, event.shiftKey) : undefined
    case "ArrowLeft":
      return event.shiftKey ? undefined : step(-1, 0)
    case "ArrowRight":
      return event.shiftKey ? undefined : step(1, 0)
    default:
      return undefined
  }
}

/** How far a timed block reaches over the busy columns to its right, in its own widths. */
const CASCADE = 1.7

const TIMED_KEYS =
  "Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowUp Alt+Shift+ArrowDown"
const DAY_KEYS = "Alt+ArrowLeft Alt+ArrowRight"

/** A task's ref after its title, muted. */
const TaskRef = (props: { readonly entry: CalendarEntry }) => (
  <Show when={props.entry.task}>{(task) => <span class="cal-chip-ref">{task().ref}</span>}</Show>
)

const Chip = (props: {
  readonly board: BoardContext
  readonly entry: CalendarEntry
  readonly class: string
  readonly style?: JSX.CSSProperties
  /** Clicks open it (the agenda, a day's list); in grids the drag decides, and only keys click. */
  readonly openOnClick?: boolean
  readonly resizable?: boolean
  readonly dragged?: boolean
  /** A place of the board's arrow keys; `false` in a day's list, where Tab goes from row to row. */
  readonly nav?: boolean
  /** A row of a list: its name starts with its time, as it shows. */
  readonly row?: boolean
  readonly children: JSX.Element
}) => {
  const movable = () => props.entry.kind === "event" && props.board.canMove(props.entry)
  const nav = () => props.nav !== false
  return (
    <button
      type="button"
      data-entry={props.entry.id}
      data-event={props.entry.occurrence?.eventId}
      data-start={props.entry.start.toISOString()}
      data-kind={props.entry.kind}
      data-nav={nav() ? props.entry.id : undefined}
      data-dragged={props.dragged === true ? "" : undefined}
      tabIndex={nav() ? -1 : 0}
      class={props.class}
      style={{ "--cal-color": props.entry.color, ...props.style }}
      aria-label={entryLabel(props.board, props.entry, props.row === true)}
      aria-keyshortcuts={
        movable()
          ? props.board.view === "week" || props.board.view === "day"
            ? TIMED_KEYS
            : DAY_KEYS
          : undefined
      }
      aria-describedby={movable() ? props.board.moveHint : undefined}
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
}

/** One row of a list of entries: the agenda's and a day's list. */
const ListRow = (props: {
  readonly board: BoardContext
  readonly entry: CalendarEntry
  readonly nav?: boolean
}) => (
  <Chip
    board={props.board}
    entry={props.entry}
    openOnClick
    row
    nav={props.nav}
    class="cal-agenda-row"
  >
    <span class="cal-dot" aria-hidden="true" />
    {/* Spaces between the parts: their text reads as words, as their name says them. */}
    <span class="cal-agenda-time">{rowTime(props.board, props.entry)}</span>{" "}
    <span class="cal-agenda-title" dir="auto">
      {props.entry.title}
    </span>{" "}
    <TaskRef entry={props.entry} />
    <Show when={props.entry.location !== ""}>
      {" "}
      <span class="cal-agenda-place">{props.entry.location}</span>
    </Show>
  </Chip>
)

/** The entries of one day, task by task, as a day's list shows them. */
const unfolded = (entries: ReadonlyArray<CalendarEntry>) =>
  entries.flatMap((entry) => (entry.kind === "due" ? (entry.tasks ?? []) : [entry]))

/**
 * A button that opens one day's list beside it: a "12 due" chip, a "+N more". The list's rows open
 * their entries; Escape closes it and focus comes back here.
 */
const DayList = (props: {
  readonly board: BoardContext
  readonly day: string
  /** A key of the board's arrow keys. */
  readonly nav: string
  readonly entries: () => ReadonlyArray<CalendarEntry>
  readonly class: string
  readonly kind?: string
  readonly style?: JSX.CSSProperties
  /** What the button shows, in words; the day follows it in its name. */
  readonly text: string
  readonly children: JSX.Element
}) => (
  <Popover
    title={formatDay(props.day, props.board.locale)}
    placement="bottom-start"
    trigger={(trigger) => (
      <button
        {...trigger}
        type="button"
        data-nav={props.nav}
        data-kind={props.kind}
        tabIndex={-1}
        class={props.class}
        style={{ "--cal-color": "var(--fg-subtle)", ...props.style }}
        aria-label={`${props.text}, ${formatDay(props.day, props.board.locale)}`}
      >
        {props.children}
      </button>
    )}
  >
    <Scoped>
      <ul class="cal-daylist">
        <EachById each={unfolded(props.entries())}>
          {(entry) => (
            <li>
              <ListRow board={props.board} entry={entry()} nav={false} />
            </li>
          )}
        </EachById>
      </ul>
    </Scoped>
  </Popover>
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
    onDone: (state, element) => {
      const entry = state.entryId === undefined ? undefined : byId().get(state.entryId)
      if (!state.moved) {
        if (entry !== undefined) {
          // The press kept focus off it (no text selection while dragging): a click gives it, so
          // the panel it opens has a place to give focus back to.
          element?.focus({ preventScroll: true })
          board().onOpen(entry)
        } else if (state.mode === "create") done(state, undefined)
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
 * An event's time, then its title on the same line, wrapping over the `lines` whole lines the place
 * has and ending in an ellipsis: a long title never pushes the time out of sight.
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
    <span class="cal-chip-title">
      <Show when={props.time}>
        {(time) => (
          <>
            <span class="cal-chip-time">{time()}</span>{" "}
          </>
        )}
      </Show>
      <span dir="auto">{props.title}</span>
    </span>
  </span>
)

/** A bar of a row of days: an event, a task, or a day's folded tasks ("12 due"). */
const Bar = (props: {
  readonly board: BoardContext
  readonly entry: CalendarEntry
  readonly style: JSX.CSSProperties
  /** Opens on a click (the all-day row); a month's bars are dragged, so only keys open them. */
  readonly openOnClick?: boolean
  /** A timed event in a month: a dot and its time. */
  readonly timed?: boolean
}) => (
  <Show
    when={props.entry.kind !== "due"}
    fallback={
      <DayList
        board={props.board}
        day={props.entry.startDate}
        nav={props.entry.id}
        kind="due"
        entries={() => [props.entry]}
        class="cal-chip cal-bar"
        style={props.style}
        text={dueText(props.board.t, props.entry.tasks?.length ?? 0)}
      >
        <span class="cal-chip-title">{dueText(props.board.t, props.entry.tasks?.length ?? 0)}</span>
      </DayList>
    }
  >
    <Chip
      board={props.board}
      entry={props.entry}
      openOnClick={props.openOnClick}
      class="cal-chip cal-bar"
      style={props.style}
    >
      <Show when={props.timed === true}>
        <span class="cal-dot" aria-hidden="true" />
      </Show>
      <EntryText
        title={props.entry.title}
        time={
          props.timed === true
            ? formatTime(props.entry.start, props.board.locale, props.board.timeZone)
            : undefined
        }
        lines={1}
      />
      <TaskRef entry={props.entry} />
    </Chip>
  </Show>
)

/** Bars beyond `LANES`, per column of a row of days. */
const hiddenPerColumn = (bars: ReadonlyArray<PlacedSpan>) => {
  const counts = new Map<number, number>()
  for (const bar of bars) {
    if (bar.lane < LANES) continue
    for (let offset = 0; offset < bar.span; offset++) {
      counts.set(bar.column + offset, (counts.get(bar.column + offset) ?? 0) + 1)
    }
  }
  return counts
}

/** A day's heading: its short name and number, as shown; then the month and year, unseen. */
const DayHeading = (props: { readonly board: BoardContext; readonly day: string }) => (
  <button
    type="button"
    class="cal-dayhead"
    data-nav={`day:${props.day}`}
    tabIndex={-1}
    data-today={props.day === props.board.today ? "" : undefined}
    data-weekend={isWeekend(props.day) ? "" : undefined}
    aria-current={props.day === props.board.today ? "date" : undefined}
    onClick={() => props.board.onDay(props.day)}
  >
    <span class="cal-dayhead-name">{formatDay(props.day, props.board.locale, "weekday")}</span>{" "}
    <span class="cal-dayhead-number">{formatDay(props.day, props.board.locale, "number")}</span>
    <span class="cal-sr-only"> {formatDay(props.day, props.board.locale, "monthYear")}</span>
  </button>
)

const TimeGrid = (props: BoardContext) => {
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
  const hidden = createMemo(() => hiddenPerColumn(spanning()))
  /** Lanes the row shows: up to three of bars, and one of "+N more" when a day has more. */
  const rows = () =>
    Math.max(
      1,
      Math.min(
        LANES,
        spanning().reduce((most, placed) => Math.max(most, placed.lane + 1), 0),
      ) + (hidden().size > 0 ? 1 : 0),
    )
  const perDay = createMemo(() =>
    props.days.map((day) => layoutDay(timed().flatMap((entry) => daySegment(entry, day) ?? []))),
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
  /**
   * The outline of what a drag makes or where it puts an event, from its first day (a block past
   * midnight runs off the column's end), and the times it will have.
   */
  const ghost = createMemo(() => {
    const drag = state()
    if (drag === null || !drag.moved) return null
    if (drag.mode === "create") {
      const low = Math.min(drag.origin.minute, drag.current.minute)
      const high = Math.max(drag.origin.minute, drag.current.minute) + SNAP_MINUTES
      const day = props.days[drag.origin.day] ?? ""
      const start = instantAt(day, low, props.timeZone)
      const end = instantAt(day, Math.min(MINUTES_PER_DAY, high), props.timeZone)
      return { day: drag.origin.day, from: low, to: high, start, end }
    }
    const entry = props.entries.find((candidate) => candidate.id === drag.entryId)
    if (entry === undefined) return null
    const minutes = drag.current.minute - drag.origin.minute
    const length = (entry.end.getTime() - entry.start.getTime()) / 60_000
    const first = props.days.indexOf(entry.startDate)
    if (drag.mode === "resize") {
      const longer = Math.max(SNAP_MINUTES - length, minutes)
      return {
        day: first,
        from: entry.startMinute,
        to: entry.startMinute + length + longer,
        start: entry.start,
        end: new Date(entry.end.getTime() + longer * 60_000),
      }
    }
    const move = ((drag.current.day - drag.origin.day) * MINUTES_PER_DAY + minutes) * 60_000
    return {
      day: first + drag.current.day - drag.origin.day,
      from: entry.startMinute + minutes,
      to: entry.startMinute + minutes + length,
      start: new Date(entry.start.getTime() + move),
      end: new Date(entry.end.getTime() + move),
    }
  })
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 60_000)
  onCleanup(() => clearInterval(timer))
  const nowMinute = () => {
    const wall = wallAt(now(), props.timeZone)
    return wall.hour * 60 + wall.minute
  }
  // With today in view, the current time shows, two hours of room above it. Otherwise mornings: the
  // hours before 7 are rarely used, and an event that starts earlier shows whole, an hour's room
  // above it. Set again as the days change and as their events come in, until the person scrolls
  // themselves. Its label shows whole above its line.
  let days = ""
  let placedAt = -1
  createEffect(() => {
    const shown = props.days.join()
    const top = props.days.includes(props.today)
      ? untrack(nowMinute) - 120
      : Math.min(
          7 * 60,
          ...perDay()
            .flat()
            .map((placed) => placed.entry.startMinute - 60),
        )
    if (scroller === undefined) return
    if (shown === days && scroller.scrollTop !== placedAt) return
    days = shown
    scroller.scrollTop = Math.max(0, (Math.max(0, top) / 60) * HOUR - LINE / 2)
    placedAt = scroller.scrollTop
  })
  const hours = Array.from({ length: 24 }, (_, hour) => hour)
  // The columns' template is the stylesheet's (`data-days`): set inline and changed later, WebKit
  // kept the old track widths, so events reached to the week's edge.
  return (
    <div class="cal-time" data-days={count()}>
      <div class="cal-time-head">
        <div class="cal-gutter" />
        <div class="cal-columns">
          <For each={props.days}>{(day) => <DayHeading board={props} day={day} />}</For>
        </div>
      </div>
      <div class="cal-allday">
        <div class="cal-gutter cal-allday-label">{props.t("allDay")}</div>
        <div class="cal-columns cal-allday-row" style={{ "--cal-rows": rows() }}>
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
          <EachById
            each={spanning().filter((placed) => placed.lane < LANES)}
            id={(placed) => placed.entry.id}
          >
            {(placed) => (
              <Bar
                board={props}
                entry={placed().entry}
                openOnClick
                style={{
                  top: `calc(${placed().lane} * var(--cal-lane) + 2px)`,
                  "inset-inline-start": `${(placed().column / count()) * 100}%`,
                  width: `${(placed().span / count()) * 100}%`,
                }}
              />
            )}
          </EachById>
          <For each={[...hidden().keys()]}>
            {(column) => (
              <Show when={props.days[column]}>
                {(day) => (
                  <DayList
                    board={props}
                    day={day()}
                    nav={`more:${day()}`}
                    entries={() =>
                      props.entries.filter((entry) => entry.spansDays && onDay(entry, day()))
                    }
                    class="cal-more cal-allday-more"
                    text={props.t("moreCount", { count: hidden().get(column) ?? 0 })}
                    style={{
                      top: `calc(${LANES} * var(--cal-lane) + 2px)`,
                      "inset-inline-start": `${(column / count()) * 100}%`,
                      width: `${(1 / count()) * 100}%`,
                    }}
                  >
                    <span class="cal-more-long">
                      {props.t("moreCount", { count: hidden().get(column) ?? 0 })}
                    </span>
                    <span class="cal-more-short">+{hidden().get(column) ?? 0}</span>
                  </DayList>
                )}
              </Show>
            )}
          </For>
        </div>
      </div>
      {/* Not a Tab stop of its own: the board moves by its arrows and keeps what has focus in view. */}
      <div class="cal-time-body" tabIndex={-1} ref={(element) => (scroller = element)}>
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
        <div class="cal-columns cal-slots" ref={(element) => (columns = element)} {...handlers}>
          <For each={props.days}>
            {(day, index) => (
              <div
                class="cal-column"
                data-today={day === props.today ? "" : undefined}
                data-weekend={isWeekend(day) ? "" : undefined}
              >
                {/* Known by the occurrence: read again (a save, a message from the server), an
                    event keeps its element, and the focus on it. */}
                <EachById each={perDay()[index()]} id={(placed) => placed.entry.id}>
                  {(placed) => {
                    const entry = () => placed().entry
                    const height = () =>
                      Math.max(
                        LINE + 2 * BLOCK_PAD,
                        ((entry().endMinute - entry().startMinute) / 60) * HOUR - 2,
                      )
                    return (
                      <Chip
                        board={props}
                        entry={entry()}
                        resizable
                        dragged={state()?.moved === true && state()?.entryId === entry().id}
                        class="cal-chip cal-block"
                        style={{
                          top: `${(entry().startMinute / 60) * HOUR}px`,
                          height: `${height()}px`,
                          "inset-inline-start": `${(placed().column / placed().columns) * 100}%`,
                          // Wider than its columns, under the later ones it overlaps: a crowded
                          // hour still shows each title where its event starts, before the next.
                          width: `${(Math.min(placed().columns - placed().column, placed().span * CASCADE) / placed().columns) * 100}%`,
                          "z-index": placed().column + 1,
                        }}
                      >
                        <EntryText
                          title={entry().title}
                          time={formatTime(entry().start, props.locale, props.timeZone)}
                          lines={Math.max(1, Math.floor((height() - 2 * BLOCK_PAD) / LINE))}
                        />
                      </Chip>
                    )
                  }}
                </EachById>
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
                    >
                      <Show when={shown().start !== undefined && shown().end !== undefined}>
                        <span class="cal-ghost-time">
                          {formatTimeRange(
                            shown().start as Date,
                            shown().end as Date,
                            props.locale,
                            props.timeZone,
                          )}
                        </span>
                      </Show>
                    </div>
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

const MonthGrid = (props: BoardContext) => {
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
      for (const [column, count] of hiddenPerColumn(bars)) {
        const day = weeks()[week]?.[column]
        if (day !== undefined) counts.set(day, count)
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
                      data-nav={`day:${day}`}
                      tabIndex={-1}
                      aria-current={day === props.today ? "date" : undefined}
                      onClick={() => props.onDay(day)}
                    >
                      {formatDay(day, props.locale, "number")}
                    </button>
                    <Show when={hidden().get(day)}>
                      {(count) => (
                        <button
                          type="button"
                          class="cal-more"
                          data-nav={`more:${day}`}
                          tabIndex={-1}
                          aria-label={`${props.t("moreCount", { count: count() })}, ${formatDay(day, props.locale)}`}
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
              <EachById
                each={placed()[index()]?.filter((bar) => bar.lane < LANES)}
                id={(bar) => bar.entry.id}
              >
                {(bar) => (
                  <Bar
                    board={props}
                    entry={bar().entry}
                    timed={!bar().entry.allDay && !bar().entry.spansDays}
                    style={{
                      top: `calc(var(--cal-month-head) + ${bar().lane} * var(--cal-lane))`,
                      "inset-inline-start": `${(bar().column / 7) * 100}%`,
                      width: `${(bar().span / 7) * 100}%`,
                    }}
                  />
                )}
              </EachById>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}

/** A day's tasks in the agenda, folded into one row that opens to show them. */
const AgendaDue = (props: { readonly board: BoardContext; readonly entry: CalendarEntry }) => {
  const [open, setOpen] = createSignal(false)
  const list = createUniqueId()
  return (
    <li>
      <button
        type="button"
        class="cal-agenda-row"
        data-kind="due"
        data-nav={props.entry.id}
        tabIndex={-1}
        style={{ "--cal-color": props.entry.color }}
        aria-expanded={open()}
        aria-controls={list}
        onClick={() => setOpen(!open())}
      >
        <span class="cal-dot" aria-hidden="true" />
        <span class="cal-agenda-time" />
        <span class="cal-agenda-title">
          {dueText(props.board.t, props.entry.tasks?.length ?? 0)}
        </span>
        <ChevronDown class="cal-agenda-chevron" aria-hidden="true" size={16} />
      </button>
      <Show when={open()}>
        <ul id={list} class="cal-agenda-list cal-agenda-sub">
          <EachById each={props.entry.tasks}>
            {(task) => (
              <li>
                <ListRow board={props.board} entry={task()} />
              </li>
            )}
          </EachById>
        </ul>
      </Show>
    </li>
  )
}

const Agenda = (props: BoardContext) => {
  const days = createMemo(() =>
    props.days
      .map((day) => ({
        day,
        // Events first, all-day then by time; the day's tasks last, folded into one row.
        entries: props.entries
          .filter((entry) => onDay(entry, day))
          .toSorted(
            (a, b) =>
              Number(a.kind !== "event") - Number(b.kind !== "event") ||
              Number(!a.spansDays) - Number(!b.spansDays) ||
              a.start.getTime() - b.start.getTime(),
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
        <EachById each={days()} id={(group) => group.day}>
          {(group) => (
            <section class="cal-agenda-day" aria-label={formatDay(group().day, props.locale)}>
              <h3 class="cal-agenda-date" data-today={group().day === props.today ? "" : undefined}>
                {(() => {
                  const head = formatDayHead(group().day, props.locale)
                  return (
                    <>
                      {head.before}
                      <span class="cal-agenda-number">{head.number}</span>
                      {head.after}
                    </>
                  )
                })()}
              </h3>
              <ul class="cal-agenda-list">
                <EachById each={group().entries}>
                  {(entry) => (
                    <Show
                      when={entry().kind === "due"}
                      fallback={
                        <li>
                          <ListRow board={props} entry={entry()} />
                        </li>
                      }
                    >
                      <AgendaDue board={props} entry={entry()} />
                    </Show>
                  )}
                </EachById>
              </ul>
            </section>
          )}
        </EachById>
      </Show>
    </div>
  )
}

const NAV = "[data-nav]"

/**
 * The board's one Tab stop: the place last focused while it is drawn, else today, else the first.
 * Runs whenever the board's contents change, so a redraw never leaves it without a stop.
 */
const keepOneStop = (board: HTMLElement, last: string | undefined) => {
  const places = [...board.querySelectorAll<HTMLElement>(NAV)]
  if (places.length === 0) return
  const chosen =
    places.find((place) => place.dataset["nav"] === last) ??
    places.find((place) => place.getAttribute("aria-current") === "date") ??
    places[0]
  for (const place of places) {
    const tab = place === chosen ? 0 : -1
    if (place.tabIndex !== tab) place.tabIndex = tab
  }
}

/** The board of `view`, its entries' menu on right click, long press or Shift+F10. */
export const Board = (props: BoardProps) => {
  const [menuFor, setMenuFor] = createSignal<CalendarEntry>()
  const byId = createMemo(() => new Map(props.entries.map((entry) => [entry.id, entry])))
  const moveHint = createUniqueId()
  const navHint = createUniqueId()
  const board: BoardContext = mergeProps(props, { moveHint })
  let element: HTMLDivElement | undefined
  let last: string | undefined
  let queued = false
  const sync = () => {
    queued = false
    if (element !== undefined) keepOneStop(element, last)
  }
  const observer = new MutationObserver(() => {
    if (queued) return
    queued = true
    queueMicrotask(sync)
  })
  onCleanup(() => observer.disconnect())
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
      return
    const from = (event.target as HTMLElement).closest<HTMLElement>(NAV)
    if (from === null || element === undefined) return
    const places = [...element.querySelectorAll<HTMLElement>(NAV)].filter(
      (place) => place === from || place.getClientRects().length > 0,
    )
    const boxes = places.map((place) => place.getBoundingClientRect())
    const at = places.indexOf(from)
    const next = places[stepBox(event.key, boxes[at] as DOMRect, boxes) ?? -1]
    if (next === undefined) return
    event.preventDefault()
    from.tabIndex = -1
    next.tabIndex = 0
    next.focus()
  }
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
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the arrows of the buttons inside it */}
        <div
          data-calendar-board
          class="cal-board"
          data-view={props.view}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the board's days and entries, one Tab stop with arrows inside
          role="group"
          aria-label={props.t("board")}
          aria-describedby={navHint}
          ref={(div) => {
            element = div
            observer.observe(div, { childList: true, subtree: true })
            queueMicrotask(sync)
          }}
          onKeyDown={onKeyDown}
          onFocusIn={(event) => {
            const place = (event.target as HTMLElement).closest<HTMLElement>(NAV)
            if (place === null) return
            last = place.dataset["nav"]
            sync()
          }}
        >
          <p id={navHint} class="cal-sr">
            {props.t("navHint")}
          </p>
          <p id={moveHint} class="cal-sr">
            {props.view === "week" || props.view === "day"
              ? props.t("moveHintTimed")
              : props.t("moveHintDays")}
          </p>
          <Switch>
            <Match when={props.view === "month"}>
              <MonthGrid {...board} />
            </Match>
            <Match when={props.view === "agenda"}>
              <Agenda {...board} />
            </Match>
            <Match when={props.view === "day"}>
              <TimeGrid {...board} />
            </Match>
            <Match when={props.view === "week"}>
              <TimeGrid {...board} />
            </Match>
          </Switch>
        </div>
      </Show>
    </ContextMenu>
  )
}
