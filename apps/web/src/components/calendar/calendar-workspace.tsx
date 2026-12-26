import { Trans, useLingui } from "@lingui/react/macro"
import { useNavigate } from "@tanstack/react-router"
import {
  keepPreviousData,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import {
  CalendarDays,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  NotebookPen,
  PanelLeft,
} from "lucide-react"
import { toast } from "sonner"
import { Temporal } from "temporal-polyfill"
import type { ProjectId, TaskId } from "@audit/domain/ids"
import type { CalendarSummary, EventOccurrence, EventScope } from "@audit/domain/calendar/schema"
import type { ListTasksQuery } from "@audit/domain/tasks/schema"
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import { Button } from "@audit/ui/button.tsx"
import { SegmentedControl, SegmentedControlItem } from "@audit/ui/segmented-control.tsx"
import { Select } from "@audit/ui/select.tsx"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@audit/ui/sheet.tsx"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { useIsMobile } from "@audit/ui/use-mobile"
import { callApi } from "@audit/web-core/api"
import { calendarPrefs, setCalendarVisible, setShowTasks } from "@audit/web-core/calendar/prefs"
import { useStore } from "../../lib/use-store.ts"
import {
  allDayInstant,
  fromWall,
  localDate,
  occurrenceKey,
} from "@audit/web-core/calendar/calendar"
import { useRealtimeScopes } from "../../lib/realtime.ts"
import { useNow } from "../../lib/use-now.ts"
import {
  calendarEventsQuery,
  calendarQuery,
  calendarsQuery,
  keys,
  projectsQuery,
} from "@audit/web-core/queries"
import { taskHref } from "@audit/web-core/entity-links"
import { useOpenDailyNote } from "../docs/daily-note.tsx"
import { EmptyState, ErrorMessage, Pending } from "../feedback.tsx"
import { filterOf, parseTaskSearch } from "@audit/web-core/tasks/search"
import { registerShortcut } from "@audit/web-core/shortcuts/keys"
import { useMediaQuery } from "../chat/use-wide-screen.ts"
import type { EntityTarget } from "../actions/types.ts"
import { AgendaList } from "./agenda-list.tsx"
import { CalendarDialog, ImportDialog, type CalendarDialogTarget } from "./calendar-dialogs.tsx"
import { CalendarList } from "./calendar-list.tsx"
import {
  daysFrom,
  dueRange,
  eventEntry,
  fetchRange,
  instantAt,
  newEventStart,
  shiftedDue,
  stepAnchor,
  taskEntry,
  viewDays,
  type CalendarEntry,
} from "@audit/web-core/calendar/model"
import { isCalendarView, type CalendarView } from "@audit/web-core/calendar/search"
import { ScopeDialog } from "./confirm-dialogs.tsx"
import { EventDetails } from "./event-details.tsx"
import { EventDialog, type EventDialogTarget } from "./event-dialog.tsx"
import { MonthGrid } from "./month-grid.tsx"
import { TimeGrid, type GridHandlers } from "./time-grid.tsx"

/** Half-width of the fallback window searched when `?event=` is outside the visible range. */
const DEEP_LINK_WINDOW_MS = 45 * 24 * 60 * 60 * 1000

/** localStorage key for the calendars column (`open` or `closed`). */
const LIST_STORAGE_KEY = "audit.calendar.list"

/** t: today, n/p: next and previous, m/w/d/a: the views, c: a new event. */
const CALENDAR_KEYS = ["t", "n", "p", "m", "w", "d", "a", "c"]

export type CalendarScope =
  | { readonly kind: "all" }
  | { readonly kind: "project"; readonly projectId: ProjectId }

/** What the URL holds: the day shown and the view; undefined keeps the defaults. */
export interface CalendarLocation {
  readonly date?: string | undefined
  readonly view?: CalendarView | undefined
}

/** Column open state: the stored choice, else open only on wide screens. */
function readListOpen(): boolean {
  const stored = localStorage.getItem(LIST_STORAGE_KEY)
  if (stored === "open") return true
  if (stored === "closed") return false
  return window.matchMedia("(min-width: 1280px)").matches
}

/** Week on wide screens, agenda on phones; read once so resizing never flips the view. */
function defaultView(): CalendarView {
  return window.matchMedia("(max-width: 767px)").matches ? "agenda" : "week"
}

/** A move or resize waiting for its answer: the entry is drawn at its new place meanwhile. */
interface PendingChange {
  readonly entry: CalendarEntry
  readonly startsAt: Date
  readonly endsAt: Date
}

/**
 * The calendar, used by `/calendar` (every calendar the person can see) and the project Calendar
 * tab (that project's calendars and task due dates). A toolbar (calendars, today, previous, next,
 * the range, daily note, view, new event) over month, week, day or agenda, filling the height.
 * Events come from the calendar API; due dates from each project's tasks calendar endpoint.
 */
export function CalendarWorkspace({
  scope,
  timezone,
  userId,
  filter,
  title,
  newRequest,
  eventParam,
  location,
  onLocationChange,
  onEventParamDone,
  onNewRequestDone,
}: {
  readonly scope: CalendarScope
  readonly timezone: string
  readonly userId: string
  readonly filter?: ListTasksQuery
  /** The page's `h1`, when the page has no header of its own. */
  readonly title?: string
  readonly newRequest?: string | undefined
  readonly eventParam?: string | undefined
  readonly location: CalendarLocation
  readonly onLocationChange: (next: CalendarLocation) => void
  readonly onEventParamDone?: (() => void) | undefined
  /** `?new=` opened the dialog: the address drops it, so a reload does not open it again. */
  readonly onNewRequestDone?: (() => void) | undefined
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { t, i18n } = useLingui()
  const prefs = useStore(calendarPrefs)
  const mobile = useIsMobile()
  const [fallbackView] = useState(defaultView)
  // Under 480 px (a phone, or a page zoomed to 400 %) a month's days are too narrow to read, so it
  // shows as the agenda unless the person picks Month here.
  const narrow = useMediaQuery("(max-width: 479px)")
  const [choseMonth, setChoseMonth] = useState(false)
  const asked = location.view ?? fallbackView
  const view: CalendarView = asked === "month" && narrow && !choseMonth ? "agenda" : asked
  const now = useNow()
  const today = localDate(new Date(now), timezone)
  const anchor = location.date ?? today
  const { first, count } = viewDays(view, anchor)
  const days = useMemo(() => daysFrom(first, count), [first, count])
  const range = useMemo(() => fetchRange(first, count, timezone), [first, count, timezone])
  const dueWindow = useMemo(() => dueRange(first, count), [first, count])

  // `?new=` opens the dialog, on arrival or later (the palette, while the calendar is open); the
  // address then drops it.
  const [createTarget, setCreateTarget] = useState<EventDialogTarget | null>(null)
  const [seenNewRequest, setSeenNewRequest] = useState<string | undefined>(undefined)
  if (newRequest !== seenNewRequest) {
    setSeenNewRequest(newRequest)
    if (newRequest !== undefined && createTarget === null) {
      setCreateTarget({
        kind: "create",
        start: newEventStart(anchor, now, timezone),
        allDay: false,
      })
    }
  }
  const newRequestDone = useEffectEvent(() => onNewRequestDone?.())
  useEffect(() => {
    if (newRequest !== undefined) newRequestDone()
  }, [newRequest])
  const [editing, setEditing] = useState<EventOccurrence | null>(null)
  const [detailKey, setDetailKey] = useState<string | null>(null)
  // The deep-linked event the user closed; kept until the `event` param is cleared from the URL.
  const [dismissedParam, setDismissedParam] = useState<string | null>(null)
  const [calendarTarget, setCalendarTarget] = useState<CalendarDialogTarget | null>(null)
  const [importing, setImporting] = useState<CalendarSummary | null>(null)
  const [listOpen, setListOpen] = useState(readListOpen)
  const [listSheet, setListSheet] = useState(false)
  const [asking, setAsking] = useState<PendingChange | null>(null)
  const [pending, setPending] = useState<ReadonlyMap<string, PendingChange>>(new Map())

  const toggleList = () => {
    if (mobile) {
      setListSheet(true)
      return
    }
    setListOpen(!listOpen)
    localStorage.setItem(LIST_STORAGE_KEY, listOpen ? "closed" : "open")
  }

  const calendarsResult = useQuery(calendarsQuery)
  const allCalendars = useMemo(() => calendarsResult.data ?? [], [calendarsResult.data])
  const calendars = useMemo(
    () =>
      scope.kind === "all"
        ? allCalendars
        : allCalendars.filter((calendar) => calendar.projectId === scope.projectId),
    [allCalendars, scope],
  )
  const colorOf = useMemo(
    () => new Map(calendars.map((calendar) => [calendar.id, calendar.color])),
    [calendars],
  )

  const events = useQuery({
    ...calendarEventsQuery(range.from, range.to),
    placeholderData: keepPreviousData,
  })

  // Wider window around the anchor date, only fetched for `?event=` links.
  const wideRange = useMemo(() => {
    const center =
      fromWall(anchor, "12:00", timezone)?.getTime() ?? Date.parse(`${anchor}T12:00:00Z`)
    return {
      from: new Date(center - DEEP_LINK_WINDOW_MS).toISOString(),
      to: new Date(center + DEEP_LINK_WINDOW_MS).toISOString(),
    }
  }, [anchor, timezone])
  const wideEvents = useQuery({
    ...calendarEventsQuery(wideRange.from, wideRange.to),
    enabled: eventParam !== undefined,
  })

  const projectsResult = useQuery(projectsQuery)
  const projects = useMemo(() => {
    const all = projectsResult.data ?? []
    return scope.kind === "all" ? all : all.filter((project) => project.id === scope.projectId)
  }, [projectsResult.data, scope])

  const taskQuery = filterOf(filter ?? parseTaskSearch({}))
  const dueQueries = useQueries({
    queries: projects.map((project) => ({
      ...calendarQuery(project.id, { ...taskQuery, from: dueWindow.from, to: dueWindow.to }),
      enabled: prefs.showTasks,
      placeholderData: keepPreviousData,
    })),
  })

  const occurrences = useMemo(() => events.data ?? [], [events.data])
  const knownOccurrences = useMemo(() => {
    const map = new Map<string, EventOccurrence>()
    for (const item of wideEvents.data ?? []) map.set(occurrenceKey(item), item)
    for (const item of occurrences) map.set(occurrenceKey(item), item)
    return map
  }, [occurrences, wideEvents.data])

  // The `?event=` occurrence, from the visible range first, then the wider window.
  const deepOccurrence = useMemo(() => {
    if (eventParam === undefined) return undefined
    return (
      occurrences.find((item) => item.eventId === eventParam) ??
      wideEvents.data?.find((item) => item.eventId === eventParam)
    )
  }, [eventParam, occurrences, wideEvents.data])

  // The details show the live occurrence, so refetches (RSVP, links) show up in them.
  const detail =
    (detailKey === null ? undefined : knownOccurrences.get(detailKey)) ??
    (deepOccurrence !== undefined && eventParam !== dismissedParam && detailKey === null
      ? deepOccurrence
      : undefined) ??
    null

  // `?event=` not found in either window: say so once, then clear the param.
  const reportedMissing = useRef<string | null>(null)
  useEffect(() => {
    if (eventParam === undefined || deepOccurrence !== undefined) return
    if (!events.isSuccess || !wideEvents.isSuccess) return
    if (reportedMissing.current === eventParam) return
    reportedMissing.current = eventParam
    toast.error(t`Event not found`)
    onEventParamDone?.()
  }, [eventParam, deepOccurrence, events.isSuccess, wideEvents.isSuccess, onEventParamDone, t])

  const entries = useMemo<ReadonlyArray<CalendarEntry>>(() => {
    const list: CalendarEntry[] = []
    for (const occurrence of occurrences) {
      if (!colorOf.has(occurrence.calendarId) || prefs.hidden.has(occurrence.calendarId)) continue
      const moved = pending.get(occurrenceKey(occurrence))
      const shown =
        moved === undefined
          ? occurrence
          : { ...occurrence, startsAt: moved.startsAt, endsAt: moved.endsAt }
      list.push(
        eventEntry(shown, timezone, colorOf.get(occurrence.calendarId) ?? "var(--fg-muted)"),
      )
    }
    if (prefs.showTasks) {
      projects.forEach((project, index) => {
        for (const item of dueQueries[index]?.data ?? []) {
          const moved = pending.get(`task:${item.id}`)
          list.push(
            taskEntry(moved === undefined ? item : { ...item, dueAt: moved.startsAt }, project.key),
          )
        }
      })
    }
    return list
  }, [occurrences, colorOf, prefs.hidden, prefs.showTasks, projects, dueQueries, timezone, pending])

  useRealtimeScopes(calendars.map((calendar) => `entity:${calendar.id}`))

  const defaultCalendarId =
    calendars.find((calendar) => !prefs.hidden.has(calendar.id))?.id ?? calendars[0]?.id ?? null

  const refreshEvents = () => queryClient.invalidateQueries({ queryKey: ["calendar-events"] })

  const settle = (id: string) =>
    setPending((prev) => {
      const next = new Map(prev)
      next.delete(id)
      return next
    })

  const retime = useMutation({
    mutationFn: async ({ change, scope: which }: { change: PendingChange; scope: EventScope }) => {
      const occurrence = change.entry.occurrence
      if (occurrence === undefined) return
      await callApi((api) =>
        api.calendar.updateEvent({
          params: { eventId: occurrence.eventId },
          payload: {
            scope: which,
            occurrenceStart: occurrence.occurrenceStart,
            version: occurrence.version,
            startsAt: change.startsAt,
            endsAt: change.endsAt,
          },
        }),
      )
    },
    onSuccess: () => toast.success(t`Event moved`),
    onError: () => toast.error(t`The event could not be moved.`),
    onSettled: async (_data, _error, { change }) => {
      await refreshEvents()
      settle(change.entry.id)
    },
  })

  const redate = useMutation({
    mutationFn: async (change: PendingChange) => {
      const task = change.entry.task
      if (task === undefined) return
      await callApi((api) =>
        api.tasks.update({
          params: { taskId: task.item.id as TaskId },
          payload: { dueAt: change.startsAt },
        }),
      )
    },
    onSuccess: () => toast.success(t`Due date changed`),
    onError: () => toast.error(t`The due date could not be changed.`),
    onSettled: async (_data, _error, change) => {
      await queryClient.invalidateQueries({ queryKey: ["calendar"] })
      await queryClient.invalidateQueries({ queryKey: keys.mine })
      settle(change.entry.id)
    },
  })

  /** Draws the change at once, then saves it; a recurring event first asks which occurrences. */
  const propose = (change: PendingChange) => {
    if (change.entry.kind === "task") {
      setPending((prev) => new Map(prev).set(change.entry.id, change))
      redate.mutate(change)
      return
    }
    if (change.entry.occurrence?.rrule !== null && change.entry.occurrence !== undefined) {
      setAsking(change)
      return
    }
    commit(change, "all")
  }

  const commit = (change: PendingChange, which: EventScope) => {
    setPending((prev) => new Map(prev).set(change.entry.id, change))
    retime.mutate({ change, scope: which })
  }

  const openEntry = useCallback(
    (entry: CalendarEntry) => {
      if (entry.task !== undefined) {
        void navigate({ to: taskHref(entry.task.projectKey, entry.task.number) })
        return
      }
      setDetailKey(entry.id)
    },
    [navigate],
  )

  const targetFor = useCallback((entry: CalendarEntry): EntityTarget | undefined => {
    const occurrence = entry.occurrence
    if (occurrence === undefined) return undefined
    return { kind: "event", event: occurrence, onOpen: () => setDetailKey(entry.id) }
  }, [])

  const canCreate = defaultCalendarId !== null
  const handlers: GridHandlers = {
    onOpen: openEntry,
    onCreateTimed: (date, from, to) => {
      if (!canCreate) return
      const start = instantAt(date, from, timezone)
      const end = instantAt(date, to, timezone)
      if (start !== undefined) setCreateTarget({ kind: "create", start, allDay: false, end })
    },
    onCreateDays: (firstDate, lastDate) => {
      if (!canCreate) return
      setCreateTarget({
        kind: "create",
        start: allDayInstant(firstDate),
        allDay: true,
        end: allDayInstant(lastDate),
      })
    },
    onRetime: (entry, date, from, to) => {
      const startsAt = instantAt(date, from, timezone)
      const endsAt = instantAt(date, to, timezone)
      if (startsAt !== undefined && endsAt !== undefined) propose({ entry, startsAt, endsAt })
    },
    onShift: (entry, shift) => {
      if (entry.kind === "task") {
        const due = shiftedDue(entry, shift)
        propose({ entry, startsAt: due, endsAt: due })
        return
      }
      const move = (instant: Date) =>
        entry.allDay
          ? new Date(instant.getTime() + shift * 86_400_000)
          : new Date(
              Temporal.Instant.fromEpochMilliseconds(instant.getTime())
                .toZonedDateTimeISO(timezone)
                .add({ days: shift }).epochMilliseconds,
            )
      propose({ entry, startsAt: move(entry.start), endsAt: move(entry.end) })
    },
    onShowDay: (date) => onLocationChange({ ...location, date, view: "day" }),
    canMove: (entry) => entry.kind === "task" || entry.occurrence !== undefined,
    targetFor,
  }

  const go = (next: CalendarLocation) => onLocationChange({ ...location, ...next })
  const pickView = (next: CalendarView) => {
    if (next === "month") setChoseMonth(true)
    onLocationChange({ ...location, view: next })
  }
  const newEvent = canCreate
    ? () =>
        setCreateTarget({
          kind: "create",
          start: newEventStart(anchor, Date.now(), timezone),
          allDay: false,
        })
    : undefined

  const dailyNote = useOpenDailyNote()
  const day = location.date ?? today

  // t: today, n/p: next and previous, m/w/d/a: the views, c: a new event.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const views: Readonly<Record<string, CalendarView>> = {
        m: "month",
        w: "week",
        d: "day",
        a: "agenda",
      }
      const picked = views[event.key]
      if (picked !== undefined) pickView(picked)
      else if (event.key === "t") onLocationChange({ ...location, date: undefined })
      else if (event.key === "n")
        onLocationChange({ ...location, date: stepAnchor(view, anchor, 1) })
      else if (event.key === "p")
        onLocationChange({ ...location, date: stepAnchor(view, anchor, -1) })
      else if (event.key === "c" && newEvent !== undefined) newEvent()
      else return
      event.preventDefault()
    }
    return registerShortcut({ keys: CALENDAR_KEYS, shift: false, run: onKeyDown })
  })

  const rangeTitle = (() => {
    const at = (date: string) => new Date(`${date}T12:00:00Z`)
    const last = days.at(-1) ?? first
    switch (view) {
      case "month":
        return new Intl.DateTimeFormat(i18n.locale, {
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        }).format(at(anchor))
      case "day":
        // "Thu, Dec 24, 2026": the full weekday and month do not fit beside the toolbar.
        return new Intl.DateTimeFormat(i18n.locale, {
          weekday: "short",
          month: "short",
          day: "numeric",
          year: "numeric",
          timeZone: "UTC",
        }).format(at(anchor))
      case "week":
      case "agenda":
        return new Intl.DateTimeFormat(i18n.locale, {
          month: "short",
          day: "numeric",
          year: "numeric",
          timeZone: "UTC",
        }).formatRange(at(first), at(last))
    }
  })()

  const viewLabels: Record<CalendarView, string> = {
    month: t`Month`,
    week: t`Week`,
    day: t`Day`,
    agenda: t`Agenda`,
  }

  const list = (
    <CalendarList
      calendars={calendars}
      pending={calendarsResult.isPending}
      hidden={prefs.hidden}
      showTasks={prefs.showTasks}
      onVisibleChange={setCalendarVisible}
      onShowTasksChange={setShowTasks}
      onNew={() =>
        setCalendarTarget(
          scope.kind === "project"
            ? { kind: "create", projectId: scope.projectId }
            : { kind: "create" },
        )
      }
      onEdit={(calendar) => setCalendarTarget({ kind: "edit", calendar })}
      onImport={setImporting}
    />
  )

  // Task due dates take a row at the top of the week and day grids: the board waits for them too,
  // or that row grows and pushes the hours down as each project answers.
  const loading =
    calendarsResult.isPending ||
    (events.isPending && !events.isError) ||
    (prefs.showTasks && (projectsResult.isPending || dueQueries.some((query) => query.isPending)))

  return (
    <div className="flex min-h-[32rem] min-w-0 flex-1 gap-4">
      {listOpen && !mobile && (
        <aside
          id="calendar-list"
          aria-label={t`Calendars`}
          // Room at both edges for focus rings, and a fixed gutter so a scrollbar never covers the
          // row menus.
          className="hidden w-60 shrink-0 overflow-x-hidden overflow-y-auto ps-0.5 pe-1 [scrollbar-gutter:stable] md:block"
        >
          {list}
        </aside>
      )}
      <Sheet open={listSheet && mobile} onOpenChange={setListSheet}>
        <SheetContent side="left" className="overflow-y-auto">
          <SheetHeader>
            <SheetTitle>{t`Calendars`}</SheetTitle>
          </SheetHeader>
          <div className="px-4 pb-4">{list}</div>
        </SheetContent>
      </Sheet>

      <section
        aria-label={t`Calendar`}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg bg-surface shadow-xs ring-1 ring-line"
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline p-2">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={listOpen && !mobile ? t`Hide calendars` : t`Show calendars`}
                  aria-expanded={mobile ? listSheet : listOpen}
                  aria-controls={mobile ? undefined : "calendar-list"}
                  onClick={toggleList}
                />
              }
            >
              <PanelLeft aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>
              {listOpen && !mobile ? t`Hide calendars` : t`Show calendars`}
            </TooltipContent>
          </Tooltip>
          <Button
            variant="outline"
            onClick={() => go({ date: undefined })}
            disabled={location.date === undefined || location.date === today}
          >
            <Trans>Today</Trans>
          </Button>
          <div className="flex items-center">
            <Button
              variant="ghost"
              size="icon"
              aria-label={t`Previous`}
              onClick={() => go({ date: stepAnchor(view, anchor, -1) })}
            >
              <ChevronLeft aria-hidden="true" className="rtl:rotate-180" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t`Next`}
              onClick={() => go({ date: stepAnchor(view, anchor, 1) })}
            >
              <ChevronRight aria-hidden="true" className="rtl:rotate-180" />
            </Button>
          </div>
          {title !== undefined && <h1 className="sr-only">{title}</h1>}
          {/* Never cut: the title wraps onto two lines before the toolbar does; with less room than
              that the view and New event wrap to a second row. */}
          <h2
            aria-live="polite"
            className="order-first w-full px-1 text-base font-semibold text-balance text-fg-strong md:order-none md:w-auto md:min-w-40 md:grow md:basis-40 md:px-0 md:text-lg"
          >
            {rangeTitle}
          </h2>
          <div className="flex items-center gap-2 max-md:w-full md:ms-auto">
            {scope.kind === "all" && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t`Daily note for ${day}`}
                      disabled={dailyNote.isPending}
                      onClick={() => dailyNote.mutate({ date: day })}
                    />
                  }
                >
                  <NotebookPen aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent>{t`Daily note for ${day}`}</TooltipContent>
              </Tooltip>
            )}
            {mobile ? (
              <Select
                aria-label={t`View`}
                value={view}
                className="min-w-0 flex-1"
                onValueChange={(value) => {
                  if (isCalendarView(value)) pickView(value)
                }}
                options={(["agenda", "day", "week", "month"] as const).map((value) => ({
                  value,
                  label: viewLabels[value],
                }))}
              />
            ) : (
              <SegmentedControl
                aria-label={t`View`}
                value={view}
                onValueChange={(value) => {
                  if (isCalendarView(value)) pickView(value)
                }}
              >
                {(["month", "week", "day", "agenda"] as const).map((value) => (
                  <SegmentedControlItem key={value} value={value}>
                    {viewLabels[value]}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            )}
            <Button disabled={newEvent === undefined} onClick={newEvent}>
              <CalendarPlus aria-hidden="true" />
              <Trans>New event</Trans>
            </Button>
          </div>
        </div>
        {dailyNote.isError && (
          <div className="border-b border-hairline px-3 py-2">
            <ErrorMessage error={dailyNote.error} />
          </div>
        )}

        {calendarsResult.isError ? (
          <div className="p-4">
            <ErrorMessage
              error={calendarsResult.error}
              onRetry={() => void calendarsResult.refetch()}
            />
          </div>
        ) : events.isError ? (
          <div className="p-4">
            <ErrorMessage error={events.error} onRetry={() => void events.refetch()} />
          </div>
        ) : loading ? (
          <BoardSkeleton />
        ) : calendars.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-4">
            <EmptyState
              icon={CalendarDays}
              title={t`No calendars yet`}
              description={t`Create one to start adding events.`}
              action={
                <Button
                  onClick={() =>
                    setCalendarTarget(
                      scope.kind === "project"
                        ? { kind: "create", projectId: scope.projectId }
                        : { kind: "create" },
                    )
                  }
                >
                  <Trans>New calendar</Trans>
                </Button>
              }
            />
          </div>
        ) : (
          <div
            data-calendar-board=""
            className="flex min-h-0 flex-1 flex-col overflow-x-auto bg-surface"
          >
            {(view === "week" || view === "day") && (
              <TimeGrid
                days={days}
                entries={entries}
                today={today}
                timezone={timezone}
                handlers={handlers}
              />
            )}
            {view === "month" && (
              <MonthGrid
                days={days}
                month={anchor.slice(0, 7)}
                entries={entries}
                today={today}
                timezone={timezone}
                handlers={handlers}
              />
            )}
            {view === "agenda" && (
              <AgendaList
                days={days}
                entries={entries}
                today={today}
                timezone={timezone}
                handlers={handlers}
                onNew={newEvent}
              />
            )}
          </div>
        )}
        {wideEvents.isError && eventParam !== undefined && (
          <div className="border-t border-hairline px-3 py-2">
            <ErrorMessage error={wideEvents.error} />
          </div>
        )}
      </section>

      <EventDetails
        occurrence={editing === null ? detail : null}
        calendars={calendars}
        userId={userId}
        timezone={timezone}
        onEdit={(occurrence) => setEditing(occurrence)}
        onOpenChange={(open) => {
          if (open) return
          setDetailKey(null)
          if (eventParam !== undefined) {
            setDismissedParam(eventParam)
            onEventParamDone?.()
          }
        }}
      />
      <EventDialog
        target={
          createTarget ??
          (editing === null
            ? null
            : { kind: "edit", occurrence: knownOccurrences.get(occurrenceKey(editing)) ?? editing })
        }
        viewerTimezone={timezone}
        userId={userId}
        calendars={calendars}
        defaultCalendarId={defaultCalendarId}
        onOpenChange={(open) => {
          if (open) return
          setCreateTarget(null)
          setEditing(null)
        }}
      />
      {asking !== null && (
        <ScopeDialog
          open
          action="edit"
          recurring
          pending={retime.isPending}
          error={null}
          onChoose={(which) => {
            commit(asking, which)
            setAsking(null)
          }}
          onOpenChange={(open) => {
            if (!open) setAsking(null)
          }}
        />
      )}
      <CalendarDialog
        target={calendarTarget}
        onOpenChange={(open) => {
          if (!open) setCalendarTarget(null)
        }}
      />
      <ImportDialog
        calendar={importing}
        onOpenChange={(open) => {
          if (!open) setImporting(null)
        }}
      />
    </div>
  )
}

/** The board's shape while calendars and events load: a toolbar-less grid of hours. */
function BoardSkeleton() {
  return (
    <Pending>
      <div aria-busy="true" className="flex min-h-0 flex-1 flex-col gap-px p-3">
        <div className="grid grid-cols-7 gap-2 pb-3">
          {Array.from({ length: 7 }, (_, index) => (
            <Skeleton key={index} className="h-8" />
          ))}
        </div>
        <div className="grid flex-1 grid-cols-7 gap-2">
          {Array.from({ length: 7 }, (_, index) => (
            <div key={index} className="space-y-2">
              <Skeleton className="h-16" style={{ marginTop: `${(index % 3) * 2 + 1}rem` }} />
              <Skeleton className="h-10" />
            </div>
          ))}
        </div>
      </div>
    </Pending>
  )
}
