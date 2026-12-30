/**
 * The calendar: its header in one row as a board's (the title; today, before and after, the range
 * in view; the view, the list of calendars, New event), the list of calendars with their colours
 * and visibility, and the board. The page and a project's view keep the view and the day in their
 * address (`?view=week&date=2026-12-24`) and remember the view; a project's view shows that
 * project's calendars and tasks.
 */
import { Scoped } from "@audit/component-sdk/web/solid"
import { Button, IconButton } from "@audit/kit/button"
import { Switch as Toggle, SegmentedControl } from "@audit/kit/choice"
import { Dialog } from "@audit/kit/dialog"
import { Kbd } from "@audit/kit/kbd"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { PageHeader } from "@audit/kit/page"
import { Popover } from "@audit/kit/popover"
import { Select } from "@audit/kit/select"
import { SidePanel } from "@audit/kit/sheet"
import { Skeleton } from "@audit/kit/skeleton"
import { announce } from "@audit/web-core/announce"
import { Calendar as MonthGrid, dateExample, parseDate } from "@audit/kit/date"
import { Field, Input } from "@audit/kit/field"
import {
  CalendarCheck,
  CalendarSearch,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileUp,
  Keyboard,
  Link2Off,
  MoreHorizontal,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
} from "lucide-solid"
import { keepPreviousData } from "@tanstack/query-core"
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import type { CalendarListing, EventOccurrence } from "../types.ts"
import {
  type CalendarAction,
  type CalendarActionGroup,
  type CalendarActionIcon,
  calendarActions,
  eventActions,
  refusal,
} from "./actions.ts"
import { calendarApi, fetchDueTasks, fetchEvents, keys } from "./api.ts"
import type { CalendarHost } from "./host.ts"
import { createQuery, fetchEvent, useCalendar } from "./app.tsx"
import { addDays, allDayDate, allDayInstant, todayIn, wallAt } from "./dates.ts"
import { CalendarForm } from "./calendar-form.tsx"
import { EventMissing, useEvent } from "./cards.tsx"
import { EventSheet } from "./event-details.tsx"
import { type EventDraft, EventDialog, ScopeDialog } from "./event-form.tsx"
import { formatDay, formatRange, formatTime } from "./format.ts"
import { ItemActions } from "./item-actions.tsx"
import { Board, type EntryShift } from "./grid.tsx"
import type { TextKey } from "./i18n.ts"
import {
  type CalendarEntry,
  daysFrom,
  dueRange,
  eventEntry,
  fetchRange,
  foldDue,
  MINUTES_PER_DAY,
  newEventStart,
  stepAnchor,
  taskEntry,
  viewDays,
} from "./model.ts"
import { calendarPrefs, setCalendarVisible, setShowTasks } from "./prefs.ts"
import { LAST_CALENDAR_KEY, openingView, remember, remembered, VIEW_KEY } from "./opening.ts"
import { calendarName } from "./names.ts"
import { calendarFor, fetchScheduleTarget, parseLink, targetLabel } from "./schedule-target.ts"
import { type CalendarView, parseCalendarSearch } from "./search.ts"

const ICONS: Readonly<Record<CalendarActionIcon, typeof Plus>> = {
  "calendar-check": CalendarCheck,
  copy: Copy,
  "external-link": ExternalLink,
  "file-up": FileUp,
  "link-2-off": Link2Off,
  "refresh-cw": RefreshCw,
  settings: Settings,
  "trash-2": Trash2,
}

/**
 * The screen's reads, made here and not in the screen: the cache keeps a query's last options,
 * and closures made in the screen would keep it after it left.
 */
const eventsQuery = (host: CalendarHost, from: string, to: string) => ({
  queryKey: keys.eventsIn(from, to),
  queryFn: () => fetchEvents(host, from, to),
  staleTime: 10_000,
  placeholderData: keepPreviousData,
})
const dueTasksQuery = (host: CalendarHost, from: string, to: string, projectId: string | null) => ({
  queryKey: keys.tasksIn(from, to, projectId),
  queryFn: () => fetchDueTasks(host, from, to, projectId),
  staleTime: 10_000,
})

const LIST_KEY = "audit.calendar.list"

/**
 * Below this much room, in rem, the list of calendars leaves the board its room: a sheet. In rem,
 * as the stylesheet's sizes: with larger text everything needs more room.
 */
const LIST_BESIDE = 56.25
/** Below this the header's row cannot hold today and the arrows beside the views and New event. */
const CRAMPED = 45

/**
 * Focus back on the board after its event left it (deleted, moved out of view): its Tab stop,
 * else New event. Tried again while a closing dialog still holds the page inert.
 */
const focusBoard = (gone?: string) => {
  let left = 60
  const attempt = () => {
    const stop = document.querySelector<HTMLElement>(
      "[data-calendar-board] [data-nav][tabindex='0']",
    )
    const target =
      stop !== null && (gone === undefined || stop.dataset["event"] !== gone)
        ? stop
        : document.querySelector<HTMLElement>(".cal-screen [data-new-event]")
    target?.focus({ preventScroll: true })
    if ((target !== null && document.activeElement === target) || --left === 0) return
    requestAnimationFrame(attempt)
  }
  requestAnimationFrame(attempt)
}

/** The calendar's keys, for its keyboard help. */
const KEYS: ReadonlyArray<{ readonly keys: ReadonlyArray<string>; readonly label: TextKey }> = [
  { keys: ["↑", "↓", "←", "→"], label: "keyArrows" },
  { keys: ["Alt", "↑ ↓ ← →"], label: "keyMove" },
  { keys: ["Alt", "Shift", "↑ ↓"], label: "keyResize" },
  { keys: ["Shift", "F10"], label: "keyMenu" },
  { keys: ["T"], label: "keyToday" },
  { keys: ["J", "K"], label: "keyStep" },
  { keys: ["M", "W", "D", "A"], label: "keyViews" },
  { keys: ["C"], label: "newEvent" },
]

/** The calendar's keys in a popover: the app's shortcut list does not name a component's. */
const KeyboardHelp = () => {
  const { t } = useCalendar()
  return (
    <Popover
      title={t("keyboard")}
      placement="top"
      trigger={(trigger) => (
        <Button {...trigger} size="sm" variant="ghost" icon={Keyboard} class="cal-list-new">
          {t("keyboard")}
        </Button>
      )}
    >
      <Scoped>
        <dl class="cal-keys">
          <For each={KEYS}>
            {(line) => (
              <div class="cal-keys-row">
                <dt>
                  <Kbd keys={line.keys} />
                </dt>
                <dd>{t(line.label)}</dd>
              </div>
            )}
          </For>
        </dl>
      </Scoped>
    </Popover>
  )
}

/** The kit's menu entries for the calendar's own action groups; asks first where they say so. */
export const menuOf = (
  groups: ReadonlyArray<CalendarActionGroup>,
  confirm: (options: {
    title: string
    description: string
    confirmLabel: string
    danger: boolean
  }) => Promise<boolean>,
): ReadonlyArray<MenuEntry> => {
  const entry = (action: CalendarAction): MenuEntry | null => {
    if (action.children !== undefined) {
      return {
        type: "submenu",
        label: action.label,
        ...(action.icon === undefined ? {} : { icon: ICONS[action.icon] }),
        entries: action.children.flatMap((child) => entry(child) ?? []),
      }
    }
    const run = action.run
    if (run === undefined) return null
    return {
      label: action.label,
      ...(action.icon === undefined ? {} : { icon: ICONS[action.icon] }),
      ...(action.variant === "destructive" ? { danger: true } : {}),
      onSelect: () => {
        const ask = action.confirm
        if (ask === undefined) return run()
        void confirm({ ...ask, danger: action.variant === "destructive" }).then((sure) => {
          if (sure) run()
        })
      },
    }
  }
  return groups
    .map((group) => group.flatMap((action) => entry(action) ?? []))
    .filter((group) => group.length > 0)
    .flatMap((group, index) => (index === 0 ? group : [{ type: "separator" as const }, ...group]))
}

/** Reads a chosen `.ics` file into a calendar. */
const importInto = (calendar: CalendarListing, done: () => void) => {
  const { context, host, t } = useCalendar()
  return () => {
    const input = document.createElement("input")
    input.type = "file"
    input.accept = ".ics,text/calendar"
    input.addEventListener("change", () => {
      const file = input.files?.[0]
      if (file === undefined) return
      void file
        .text()
        .then((text) => calendarApi(host).importIcs(calendar.id, text))
        .then(
          async (result) => {
            host.toast.success(t("imported", { count: result.imported }))
            await context.queryClient.invalidateQueries({ queryKey: keys.events })
            done()
          },
          (error: unknown) => host.toast.error(refusal(t, error)),
        )
    })
    input.click()
  }
}

const CalendarRow = (props: {
  readonly calendar: CalendarListing
  readonly onSettings: (calendar: CalendarListing) => void
}) => {
  const app = useCalendar()
  const { context, host, t } = app
  const hidden = () => calendarPrefs.get().hidden.has(props.calendar.id)
  const [version, setVersion] = createSignal(0)
  onCleanup(calendarPrefs.subscribe(() => setVersion((value) => value + 1)))
  const shown = () => (version(), !hidden())
  const name = () => calendarName(props.calendar, app.calendars() ?? [], t)
  const importer = importInto(props.calendar, () => {})
  const entries = () =>
    menuOf(
      calendarActions({ host, client: context.queryClient, t }, props.calendar, {
        onEdit: () => props.onSettings(props.calendar),
        onImport: importer,
      }).map((group) =>
        group.filter((action) => action.id !== "regenerate-feed" && action.id !== "disable-feed"),
      ),
      context.confirm,
    )
  return (
    <li class="cal-list-row">
      <button
        type="button"
        class="cal-list-toggle"
        aria-pressed={shown()}
        style={{ "--cal-color": props.calendar.color }}
        onClick={() => setCalendarVisible(props.calendar.id, !shown())}
      >
        <span class="cal-check" aria-hidden="true" />
        <span class="cal-list-name">{name()}</span>
      </button>
      <Show when={props.calendar.access.manage}>
        <Menu
          entries={entries()}
          placement="bottom-end"
          trigger={(trigger) => (
            <IconButton
              {...trigger}
              icon={MoreHorizontal}
              size="sm"
              label={t("calendarActions", { name: name() })}
            />
          )}
        />
      </Show>
    </li>
  )
}

/** The calendars the person sees, by kind, with their colours and whether they show. */
const CalendarList = (props: {
  readonly calendars: ReadonlyArray<CalendarListing>
  readonly onSettings: (calendar: CalendarListing | null) => void
  readonly mayCreate: boolean
}) => {
  const { context, t } = useCalendar()
  const me = () => context.user?.id
  const groups = createMemo(() => {
    const list = props.calendars
    return [
      { label: t("mine"), items: list.filter((calendar) => calendar.ownerUserId === me()) },
      { label: t("teamCalendars"), items: list.filter((calendar) => calendar.teamId !== null) },
      {
        label: t("projectCalendars"),
        items: list.filter((calendar) => calendar.projectId !== null),
      },
      {
        label: t("others"),
        items: list.filter(
          (calendar) =>
            calendar.ownerUserId !== null &&
            calendar.ownerUserId !== me() &&
            calendar.teamId === null,
        ),
      },
    ].filter((group) => group.items.length > 0)
  })
  const [tasks, setTasks] = createSignal(calendarPrefs.get().showTasks)
  onCleanup(calendarPrefs.subscribe(() => setTasks(calendarPrefs.get().showTasks)))
  return (
    <nav class="cal-list" aria-label={t("calendars")}>
      <For each={groups()}>
        {(group) => (
          <section class="cal-list-group">
            <h3 class="cal-list-heading">{group.label}</h3>
            <ul>
              <For each={group.items}>
                {(calendar) => <CalendarRow calendar={calendar} onSettings={props.onSettings} />}
              </For>
            </ul>
          </section>
        )}
      </For>
      <div class="cal-list-group">
        <Toggle
          class="cal-list-switch"
          label={t("showTasks")}
          checked={tasks()}
          onChange={setShowTasks}
        />
      </div>
      <Show when={props.mayCreate}>
        <Button
          size="sm"
          variant="ghost"
          icon={Plus}
          class="cal-list-new"
          onClick={() => props.onSettings(null)}
        >
          {t("newCalendar")}
        </Button>
      </Show>
      <KeyboardHelp />
    </nav>
  )
}

export interface ScreenLocation {
  readonly view?: CalendarView | undefined
  readonly date?: string | undefined
  readonly event?: string | undefined
}

export interface CalendarScreenProps {
  /** The address query of the page or of the project's view. */
  readonly search: URLSearchParams
  /** A project's view: its calendars and its tasks only. */
  readonly project?: { readonly id: string; readonly slug: string }
  /** Sets the address query, in place of the current one. */
  readonly go: (query: URLSearchParams) => void
}

export const CalendarScreen = (props: CalendarScreenProps) => {
  const app = useCalendar()
  const { context, host, t } = app
  const query = () => props.search
  const search = createMemo(() => parseCalendarSearch(Object.fromEntries(query())))
  const today = () => todayIn(context.timeZone)
  const view = (): CalendarView => openingView(search().view)
  const anchor = () => search().date ?? today()
  const range = createMemo(() => viewDays(view(), anchor()))
  const days = createMemo(() => daysFrom(range().first, range().count))
  const window = createMemo(() => fetchRange(range().first, range().count, context.timeZone))
  const projectId = () => {
    if (props.project !== undefined) return props.project.id
    const asked = search().project
    if (asked === undefined) return null
    const calendars = app.calendars() ?? []
    return (
      calendars.find((calendar) => calendar.projectId === asked || calendar.projectSlug === asked)
        ?.projectId ?? null
    )
  }

  const go = (change: Readonly<Record<string, string | undefined>>) => {
    const next = new URLSearchParams(query())
    for (const [name, value] of Object.entries(change)) {
      if (value === undefined) next.delete(name)
      else next.set(name, value)
    }
    props.go(next)
  }
  const setView = (next: CalendarView) => {
    remember(VIEW_KEY, next)
    go({ view: next })
  }

  const events = createQuery(context, () => eventsQuery(host, window().from, window().to))
  const [prefs, setPrefs] = createSignal(calendarPrefs.get())
  onCleanup(calendarPrefs.subscribe(() => setPrefs(calendarPrefs.get())))
  const dues = createMemo(() => dueRange(range().first, range().count))
  const tasks = createQuery(context, () => ({
    ...dueTasksQuery(host, dues().from, dues().to, projectId()),
    enabled: prefs().showTasks,
  }))

  const scoped = createMemo(() => {
    const calendars = app.calendars() ?? []
    const project = projectId()
    return project === null
      ? calendars
      : calendars.filter((calendar) => calendar.projectId === project)
  })
  const entries = createMemo((): ReadonlyArray<CalendarEntry> => {
    const calendars = new Map(scoped().map((calendar) => [calendar.id, calendar]))
    const hidden = prefs().hidden
    const zone = context.timeZone
    const out: Array<CalendarEntry> = []
    for (const occurrence of events().data ?? []) {
      const calendar = calendars.get(occurrence.calendarId)
      // Invitations from calendars the person cannot read show in their own colour.
      if (calendar === undefined && projectId() !== null) continue
      if (calendar !== undefined && hidden.has(calendar.id)) continue
      out.push(eventEntry(occurrence, zone, calendar?.color ?? "var(--fg-subtle)"))
    }
    if (prefs().showTasks) {
      for (const task of tasks().data ?? []) {
        if (task.done) continue
        out.push(taskEntry(task, task.ref?.split("#")[0] ?? "", projectId() !== null))
      }
    }
    return foldDue(out)
  })

  // Dialogs: an event's sheet, its form, a calendar's settings.
  const [sheet, setSheet] = createSignal<EventOccurrence | null>(null)
  const [draft, setDraft] = createSignal<EventDraft | null>(null)
  const [settings, setSettings] = createSignal<CalendarListing | null | undefined>(undefined)
  const [shifting, setShifting] = createSignal<{
    run: (scope: "this" | "following" | "all") => void
  } | null>(null)
  const writable = () => scoped().filter((calendar) => calendar.access.edit)
  /** The calendar in view, else the one last used, else the person's own before a project's. */
  const defaultCalendar = () => {
    const last = remembered(LAST_CALENDAR_KEY)
    return (
      writable().find((calendar) => calendar.id === search().calendar) ??
      writable().find((calendar) => calendar.id === last) ??
      writable().find((calendar) => calendar.projectId === null) ??
      writable()[0]
    )?.id
  }

  const startNew = (start?: Date, end?: Date, allDay = false) => {
    if (writable().length === 0) return
    const from = start ?? newEventStart(anchor(), Date.now(), context.timeZone)
    setDraft({
      mode: "new",
      start: from,
      end: end ?? new Date(from.getTime() + 3_600_000),
      allDay,
      calendarId: defaultCalendar(),
    })
  }

  // `?new=1` opens the form once, and the address forgets it so a reload opens nothing. With
  // `link=task:<id>` it starts from the task: its title, its project's calendar, the link named.
  createEffect(
    on(
      () => [search().new, app.calendars() !== undefined] as const,
      ([asked, loaded]) => {
        if (asked === undefined || !loaded) return
        const link = parseLink(query().get("link"))
        go({ new: undefined, link: undefined })
        if (link === undefined) return startNew()
        if (writable().length === 0) return
        const from = newEventStart(anchor(), Date.now(), context.timeZone)
        void fetchScheduleTarget(host, link.id).then(
          (target) =>
            setDraft({
              mode: "new",
              start: from,
              end: new Date(from.getTime() + 3_600_000),
              allDay: false,
              calendarId: calendarFor(target, app.calendars() ?? [], context.user?.id),
              title: target.title,
              link: { kind: target.kind, id: target.id, label: targetLabel(target) },
            }),
          (error: unknown) => host.toast.error(refusal(t, error)),
        )
      },
    ),
  )

  // `?event=` opens the event; one the person cannot see says so instead.
  const linked = useEvent(() => search().event)
  createEffect(
    on(
      () => linked().data,
      (found) => {
        if (found !== undefined && found !== null) setSheet(found)
      },
    ),
  )
  const missing = () => search().event !== undefined && linked().data === null

  const openEntry = (entry: CalendarEntry) => {
    if (entry.occurrence !== undefined) return setSheet(entry.occurrence)
    const task = entry.task
    if (task === undefined) return
    if (task.projectSlug !== "") context.open(`/p/${task.projectSlug}/t/${task.number}`)
    else context.open(`/t/${task.item.id}`)
  }
  const closeSheet = () => {
    setSheet(null)
    if (search().event !== undefined) go({ event: undefined })
  }
  /** Where an event moved to, in words: its day and, unless all day, its time. */
  const describe = (startsAt: Date, allDay: boolean) =>
    allDay
      ? formatDay(allDayDate(startsAt), context.locale)
      : `${formatDay(wallAt(startsAt.getTime(), context.timeZone).date, context.locale)}, ${formatTime(startsAt, context.locale, context.timeZone)}`

  const shift = (entry: CalendarEntry, change: EntryShift) => {
    const event = entry.occurrence
    if (event === undefined || !app.canEdit(event)) return
    const move = change.days * MINUTES_PER_DAY * 60_000 + change.minutes * 60_000
    let startsAt = event.startsAt
    let endsAt = event.endsAt
    if (event.allDay) {
      startsAt = allDayInstant(addDays(allDayDate(event.startsAt), change.days))
      endsAt = allDayInstant(addDays(allDayDate(event.endsAt), change.days))
    } else if (change.resize) {
      endsAt = new Date(Math.max(startsAt.getTime() + 15 * 60_000, endsAt.getTime() + move))
    } else {
      startsAt = new Date(startsAt.getTime() + move)
      endsAt = new Date(endsAt.getTime() + move)
    }
    const run = (scope: "this" | "following" | "all") =>
      void calendarApi(host)
        .updateEvent(event.eventId, {
          scope,
          version: event.version,
          startsAt,
          endsAt,
          ...(event.rrule === null ? {} : { occurrenceStart: event.occurrenceStart }),
        })
        .then(
          async () => {
            await context.queryClient.invalidateQueries({ queryKey: keys.events })
            if (change.keyboard !== true) {
              // A single event is put back exactly as it was; a recurring one's change made or
              // split rows, which no request takes back.
              const back =
                scope === "all" && event.rrule === null
                  ? () =>
                      void fetchEvent(host, event.eventId)
                        .then(async (now) => {
                          if (now === null) return
                          await calendarApi(host).updateEvent(event.eventId, {
                            scope: "all",
                            version: now.version,
                            startsAt: event.startsAt,
                            endsAt: event.endsAt,
                          })
                          await context.queryClient.invalidateQueries({ queryKey: keys.events })
                        })
                        .catch((error: unknown) => host.toast.error(refusal(t, error)))
                  : undefined
              context.toast({
                title: t(change.resize ? "endsAt" : "movedTo", {
                  when: describe(change.resize ? endsAt : startsAt, event.allDay),
                }),
                tone: "success",
                ...(back === undefined ? {} : { action: { label: t("undo"), onClick: back } }),
              })
              return
            }
            announce(
              t(change.resize ? "endsAt" : "movedTo", {
                when: describe(change.resize ? endsAt : startsAt, event.allDay),
              }),
            )
            // The event is drawn anew where it landed; focus follows it there.
            requestAnimationFrame(() => {
              const board = document.querySelector("[data-calendar-board]")
              const landed =
                board?.querySelector<HTMLElement>(
                  `[data-event="${event.eventId}"][data-start="${startsAt.toISOString()}"]`,
                ) ?? board?.querySelector<HTMLElement>(`[data-event="${event.eventId}"]`)
              if (landed === null || landed === undefined) return focusBoard(event.eventId)
              landed.tabIndex = 0
              landed.focus()
            })
          },
          (error: unknown) => host.toast.error(refusal(t, error)),
        )
    if (event.rrule === null) run("all")
    else setShifting({ run })
  }

  const entryMenu = (entry: CalendarEntry): ReadonlyArray<MenuEntry> => {
    const event = entry.occurrence
    if (event === undefined) {
      return [{ label: t("open"), icon: ExternalLink, onSelect: () => openEntry(entry) }]
    }
    const invited = event.attendees.some(
      (attendee) => attendee.principalType === "user" && attendee.principalId === context.user?.id,
    )
    const groups = eventActions({ host, client: context.queryClient, t }, event, {
      onOpen: () => setSheet(event),
    }).map((group) =>
      group.filter(
        (action) =>
          (action.id !== "rsvp" || invited) && (action.id !== "delete" || app.canDelete(event)),
      ),
    )
    return menuOf(groups, context.confirm)
  }

  const [listOpen, setListOpen] = createSignal(
    // Open by default where the board keeps room for seven days beside it.
    remembered(LIST_KEY) === null
      ? matchMedia("(min-width: 1280px)").matches
      : remembered(LIST_KEY) === "open",
  )
  // Short of room the list is a sheet over the page, closed until asked for, so the events lead.
  const [narrow, setNarrow] = createSignal(false)
  // Shorter still beside the app's sidebar, today and the arrows take a row under the header, so
  // nothing in it overlaps (phones give the header's toolbar a row of its own already).
  const [cramped, setCramped] = createSignal(false)
  const [sheetOpen, setSheetOpen] = createSignal(false)
  let screen: HTMLDivElement | undefined
  onMount(() => {
    if (screen === undefined) return
    const measure = () => {
      if (screen === undefined) return
      const style = getComputedStyle(screen)
      const width =
        (screen.clientWidth -
          parseFloat(style.paddingInlineStart) -
          parseFloat(style.paddingInlineEnd)) /
        parseFloat(getComputedStyle(document.documentElement).fontSize)
      setNarrow(width < LIST_BESIDE)
      setCramped(width < CRAMPED && matchMedia("(min-width: 768px)").matches)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(screen)
    onCleanup(() => observer.disconnect())
  })
  const listShown = () => (narrow() ? sheetOpen() : listOpen())
  const toggleList = () => {
    if (narrow()) return setSheetOpen(!sheetOpen())
    const next = !listOpen()
    remember(LIST_KEY, next ? "open" : "closed")
    setListOpen(next)
  }
  const [choosing, setChoosing] = createSignal(false)
  const [typedDate, setTypedDate] = createSignal("")
  const [dateError, setDateError] = createSignal<string>()
  const nav = () => (
    <div class="cal-nav">
      <Button onClick={() => go({ date: undefined })}>{t("today")}</Button>
      <IconButton
        icon={ChevronLeft}
        label={t("previous")}
        onClick={() => go({ date: stepAnchor(view(), anchor(), -1) })}
      />
      <IconButton
        icon={ChevronRight}
        label={t("next")}
        onClick={() => go({ date: stepAnchor(view(), anchor(), 1) })}
      />
      <Popover
        open={choosing()}
        onOpenChange={setChoosing}
        label={t("chooseDate")}
        trigger={(trigger) => (
          <IconButton {...trigger} icon={CalendarSearch} label={t("chooseDate")} />
        )}
      >
        {/* A date typed ("Mar 3 2031", "tomorrow"), for one far away, or one picked in its month. */}
        <form
          class="cal-goto"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            const text = typedDate().trim()
            const date = parseDate(text, context.locale, today())
            if (date === null) return setDateError(t("notADate", { text }))
            setChoosing(false)
            go({ date: date === today() ? undefined : date })
          }}
        >
          <Field label={t("dateField")} error={dateError()}>
            <Input
              value={typedDate()}
              placeholder={dateExample(context.locale, today())}
              invalid={dateError() !== undefined}
              aria-invalid={dateError() !== undefined}
              onInput={(event) => {
                setTypedDate(event.currentTarget.value)
                setDateError(undefined)
              }}
            />
          </Field>
        </form>
        <MonthGrid
          value={anchor()}
          locale={context.locale}
          onSelect={(date) => {
            setChoosing(false)
            go({ date: date === today() ? undefined : date })
          }}
        />
      </Popover>
      <h2 class="cal-range" aria-live="polite">
        <span class="cal-range-long">{title(false)}</span>
        <span class="cal-range-short">{title(true)}</span>
      </h2>
    </div>
  )
  const list = () => (
    <Show when={app.calendars()} fallback={<Skeleton class="cal-list-skeleton" />}>
      {(calendars) => (
        <CalendarList
          calendars={props.project === undefined ? calendars() : scoped()}
          onSettings={setSettings}
          mayCreate={mayCreateCalendar()}
        />
      )}
    </Show>
  )

  // Keys: t today, j and k next and previous, m w d a the views, c a new event.
  onMount(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest("input, textarea, select, [role=dialog], [role=menu], [role=listbox]") !==
            null)
      )
        return
      const views: Readonly<Record<string, CalendarView>> = {
        m: "month",
        w: "week",
        d: "day",
        a: "agenda",
      }
      const asked = views[event.key]
      if (asked !== undefined) setView(asked)
      else if (event.key === "t") go({ date: undefined })
      else if (event.key === "j") go({ date: stepAnchor(view(), anchor(), 1) })
      else if (event.key === "k") go({ date: stepAnchor(view(), anchor(), -1) })
      else if (event.key === "c") startNew()
      else return
      event.preventDefault()
    }
    document.addEventListener("keydown", keydown)
    onCleanup(() => document.removeEventListener("keydown", keydown))
  })

  const title = (short: boolean) => {
    const first = range().first
    if (view() === "month")
      return formatRange(
        anchor().slice(0, 7) + "-01",
        addDays(addDays(anchor().slice(0, 7) + "-01", 32).slice(0, 7) + "-01", -1),
        context.locale,
        short,
      )
    return formatRange(first, addDays(first, range().count - 1), context.locale, short)
  }
  const mayCreateCalendar = () => props.project === undefined

  const views = () => [
    { value: "month", label: t("month") },
    { value: "week", label: t("week") },
    { value: "day", label: t("day") },
    { value: "agenda", label: t("agenda") },
  ]

  return (
    <div
      class="cal-screen"
      ref={(element) => (screen = element)}
      data-list={!narrow() && listOpen() ? "open" : "closed"}
    >
      <PageHeader
        class="cal-header"
        size="compact"
        phoneTitle={false}
        title={t("calendar")}
        toolbar={cramped() ? undefined : nav()}
        actions={
          <>
            {/* Short of room, the four views fold into one picker. */}
            <span class="cal-views-wide">
              <SegmentedControl
                label={t("view")}
                value={view()}
                options={views()}
                onChange={(next) => setView(next as CalendarView)}
              />
            </span>
            <span class="cal-views-narrow">
              <Select
                label={t("view")}
                hideLabel
                value={view()}
                options={views()}
                onChange={(next) => setView(next as CalendarView)}
              />
            </span>
            {/* The person's own note of the day shown; a project's calendar has no person's day. */}
            <Show when={props.project === undefined}>
              <IconButton
                icon={NotebookPen}
                label={t("dailyNoteFor", { day: formatDay(anchor(), context.locale) })}
                onClick={() =>
                  void context
                    .openDailyNote(anchor())
                    .catch(() => context.toast({ title: t("dailyNoteFailed"), tone: "error" }))
                }
              />
            </Show>
            <ItemActions
              place="calendar"
              on={{ item: null, period: window() }}
              label={t("moreForPeriod")}
            />
            <IconButton
              icon={listShown() ? PanelLeftClose : PanelLeftOpen}
              label={listShown() ? t("hideCalendars") : t("showCalendars")}
              aria-expanded={listShown()}
              onClick={toggleList}
            />
            <Show when={writable().length > 0}>
              <Button
                variant="primary"
                icon={Plus}
                collapse
                data-new-event=""
                onClick={() => startNew()}
              >
                {t("newEvent")}
              </Button>
            </Show>
          </>
        }
      />
      <Show when={cramped()}>{nav()}</Show>
      <Show when={missing()}>
        <EventMissing />
      </Show>
      <div class="cal-body">
        <Show when={!narrow() && listOpen()}>{list()}</Show>
        <SidePanel
          open={narrow() && sheetOpen()}
          onOpenChange={setSheetOpen}
          title={t("calendars")}
          width={320}
        >
          <Scoped>{list()}</Scoped>
        </SidePanel>
        <div class="cal-main">
          {/* Built once the calendars are known: events need their colours and rights. */}
          <Board
            ready={app.calendars() !== undefined}
            view={view()}
            days={days()}
            entries={entries()}
            today={today()}
            locale={context.locale}
            timeZone={context.timeZone}
            t={t}
            canCreate={writable().length > 0}
            canMove={(entry) => entry.occurrence !== undefined && app.canEdit(entry.occurrence)}
            onCreate={(range) => startNew(range.start, range.end, range.allDay)}
            onOpen={openEntry}
            onShift={shift}
            onDay={(date) => go({ view: "day", date })}
            menu={entryMenu}
          />
        </div>
      </div>
      <EventSheet
        event={sheet()}
        onClose={closeSheet}
        onDeleted={() => {
          const gone = sheet()?.eventId
          closeSheet()
          focusBoard(gone)
        }}
        onEdit={(event) => {
          closeSheet()
          setDraft({ mode: "edit", event })
        }}
      />
      <EventDialog draft={draft()} onClose={() => setDraft(null)} />
      <ScopeDialog
        open={shifting() !== null}
        onChoose={(scope) => {
          const pending = shifting()
          setShifting(null)
          if (scope !== null) pending?.run(scope)
        }}
      />
      <Dialog
        open={settings() !== undefined}
        onOpenChange={(open) => {
          if (!open) setSettings(undefined)
        }}
        size="sm"
        title={settings() === null ? t("newCalendar") : t("calendarSettings")}
      >
        <Scoped>
          <Show when={settings() !== undefined}>
            <CalendarForm
              calendar={settings() ?? null}
              projectId={props.project?.id}
              onDone={() => setSettings(undefined)}
            />
          </Show>
        </Scoped>
      </Dialog>
    </div>
  )
}
