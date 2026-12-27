/**
 * The calendar: its toolbar (today, before and after, the range in view, the view, the list of
 * calendars, New event), the list of calendars with their colours and visibility, and the board.
 * The page keeps the view and the day in its address (`?view=week&date=2026-12-24`) and
 * remembers the view; a project's view shows that project's calendars and tasks.
 */
import { Scoped } from "@audit/component-sdk/web/solid"
import { Button, IconButton } from "@audit/kit/button"
import { Switch as Toggle, SegmentedControl } from "@audit/kit/choice"
import { Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { Select } from "@audit/kit/select"
import { Skeleton } from "@audit/kit/skeleton"
import {
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileUp,
  Link2Off,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
} from "lucide-solid"
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { CalendarListing, EventLinkKind, EventOccurrence } from "../types.ts"
import {
  type CalendarAction,
  type CalendarActionGroup,
  type CalendarActionIcon,
  calendarActions,
  eventActions,
  refusal,
} from "./actions.ts"
import { calendarApi, fetchDueTasks, fetchEvents, keys } from "./api.ts"
import { createQuery, useCalendar } from "./app.tsx"
import { addDays, allDayDate, allDayInstant } from "./dates.ts"
import { EventMissing, EventSheet, useEvent } from "./event-details.tsx"
import { type EventDraft, EventDialog, ScopeDialog } from "./event-form.tsx"
import { formatRange, todayIn } from "./format.ts"
import { Board, type EntryShift } from "./grid.tsx"
import {
  type CalendarEntry,
  daysFrom,
  dueRange,
  eventEntry,
  fetchRange,
  MINUTES_PER_DAY,
  newEventStart,
  stepAnchor,
  taskEntry,
  viewDays,
} from "./model.ts"
import { calendarPrefs, setCalendarVisible, setShowTasks } from "./prefs.ts"
import { type CalendarView, isCalendarView, parseCalendarSearch } from "./search.ts"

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

const VIEW_KEY = "audit.calendar.view"
const LIST_KEY = "audit.calendar.list"

const remembered = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Storage blocked: the choice holds for this visit.
  }
}

const isPhone = () => matchMedia("(max-width: 639px)").matches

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

/** A CSS colour as `#rrggbb`, the form calendars keep. */
const hexOf = (css: string): string => {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 1
  const paint = canvas.getContext("2d")
  if (paint === null) return ""
  paint.fillStyle = css
  paint.fillRect(0, 0, 1, 1)
  const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data
  return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`
}

const PRESETS = ["blue", "violet", "green", "teal", "red", "amber"] as const

/** A calendar's name and colour: a new one, or one the person manages. */
export const CalendarForm = (props: {
  readonly calendar: CalendarListing | null
  readonly projectId?: string | undefined
  readonly onDone: () => void
}) => {
  const { context, host, t } = useCalendar()
  const swatches = PRESETS.map((name) => hexOf(context.token(`accent-preset-${name}`))).filter(
    (hex) => hex !== "",
  )
  const [state, setState] = createStore({
    name: props.calendar?.name ?? "",
    color: props.calendar?.color ?? swatches[0] ?? hexOf(context.token("accent")),
    teamId: "",
    error: "",
    busy: false,
  })
  const teams = createQuery(context, () => ({
    queryKey: [...keys.all, "invitable"] as const,
    queryFn: () =>
      host.fetch("/invitable").then((response) => response.json()) as Promise<
        ReadonlyArray<{ type: string; id: string; name: string; projectId: string | null }>
      >,
    enabled: props.calendar === null && props.projectId === undefined,
    staleTime: 60_000,
  }))
  // Team calendars need `teams.manage`, which owners and admins hold.
  const mayTeam = () =>
    props.calendar === null &&
    props.projectId === undefined &&
    (context.user?.role === "owner" || context.user?.role === "admin")
  const save = async () => {
    if (state.name.trim() === "") return setState("error", t("fillIn", { field: t("name") }))
    setState({ busy: true, error: "" })
    const api = calendarApi(host)
    try {
      if (props.calendar === null) {
        await api.createCalendar({
          name: state.name.trim(),
          color: state.color,
          ...(state.teamId === "" ? {} : { teamId: state.teamId }),
          ...(props.projectId === undefined ? {} : { projectId: props.projectId }),
        })
      } else {
        await api.updateCalendar(props.calendar.id, {
          name: state.name.trim(),
          color: state.color,
          version: props.calendar.version,
        })
      }
      await context.queryClient.invalidateQueries({ queryKey: keys.calendars })
      props.onDone()
    } catch (error) {
      setState("error", refusal(t, error))
    } finally {
      setState("busy", false)
    }
  }
  return (
    <form
      class="cal-form"
      id="calendar-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <Field label={t("name")} error={state.error === "" ? undefined : state.error}>
        <Input
          value={state.name}
          onInput={(event) => setState("name", event.currentTarget.value)}
        />
      </Field>
      <fieldset class="cal-form-group">
        <legend class="cal-form-label">{t("color")}</legend>
        <div class="cal-swatches">
          <For each={swatches}>
            {(hex, index) => (
              <button
                type="button"
                class="cal-swatch-button"
                style={{ "--cal-color": hex }}
                aria-label={t("colorNumber", { number: index() + 1 })}
                aria-pressed={state.color === hex}
                onClick={() => setState("color", hex)}
              />
            )}
          </For>
          <label class="cal-swatch-custom">
            <span class="cal-sr">{t("customColor")}</span>
            <input
              type="color"
              value={state.color}
              onInput={(event) => setState("color", event.currentTarget.value)}
            />
          </label>
        </div>
      </fieldset>
      <Show when={mayTeam()}>
        <Select
          label={t("team")}
          value={state.teamId}
          options={[
            { value: "", label: t("justMe") },
            ...(teams().data ?? [])
              .filter((entry) => entry.type === "team" && entry.projectId === null)
              .map((team) => ({ value: team.id, label: team.name })),
          ]}
          onChange={(teamId) => setState("teamId", teamId)}
        />
      </Show>
      <div class="cal-form-actions">
        <Button onClick={() => props.onDone()}>{t("cancel")}</Button>
        <Button variant="primary" type="submit" loading={state.busy}>
          {props.calendar === null ? t("create") : t("save")}
        </Button>
      </div>
    </form>
  )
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
        <span class="cal-list-name">{props.calendar.name}</span>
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
              label={t("calendarActions", { name: props.calendar.name })}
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
        <Toggle label={t("showTasks")} checked={tasks()} onChange={setShowTasks} />
      </div>
      <Show when={props.mayCreate}>
        <Button size="sm" variant="ghost" icon={Plus} onClick={() => props.onSettings(null)}>
          {t("newCalendar")}
        </Button>
      </Show>
    </nav>
  )
}

export interface ScreenLocation {
  readonly view?: CalendarView | undefined
  readonly date?: string | undefined
  readonly event?: string | undefined
}

export interface CalendarScreenProps {
  /** The page's address query, or `undefined` in a project's view (which keeps its own). */
  readonly search?: URLSearchParams
  /** A project's view: its calendars and its tasks only. */
  readonly project?: { readonly id: string; readonly slug: string }
  /** Sets the page's address (the page) or follows it in memory (a project's view). */
  readonly go: (query: URLSearchParams) => void
}

export const CalendarScreen = (props: CalendarScreenProps) => {
  const app = useCalendar()
  const { context, host, t } = app
  const [local, setLocal] = createSignal(new URLSearchParams())
  const query = () => props.search ?? local()
  const search = createMemo(() => parseCalendarSearch(Object.fromEntries(query())))
  const today = () => todayIn(context.timeZone)
  const view = (): CalendarView => {
    const asked = search().view
    if (asked !== undefined) return asked
    const kept = remembered(VIEW_KEY)
    return isCalendarView(kept) ? kept : isPhone() ? "agenda" : "week"
  }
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
    if (props.search === undefined) setLocal(next)
    props.go(next)
  }
  const setView = (next: CalendarView) => {
    remember(VIEW_KEY, next)
    go({ view: next })
  }

  const events = createQuery(context, () => ({
    queryKey: keys.eventsIn(window().from, window().to),
    queryFn: () => fetchEvents(host, window().from, window().to),
    staleTime: 10_000,
    placeholderData: (previous: ReadonlyArray<EventOccurrence> | undefined) => previous,
  }))
  const [prefs, setPrefs] = createSignal(calendarPrefs.get())
  onCleanup(calendarPrefs.subscribe(() => setPrefs(calendarPrefs.get())))
  const dues = createMemo(() => dueRange(range().first, range().count))
  const tasks = createQuery(context, () => ({
    queryKey: keys.tasksIn(dues().from, dues().to, projectId()),
    queryFn: () => fetchDueTasks(host, dues().from, dues().to, projectId()),
    staleTime: 10_000,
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
        out.push(taskEntry(task, task.ref?.split("#")[0] ?? ""))
      }
    }
    return out
  })

  // Dialogs: an event's sheet, its form, a calendar's settings.
  const [sheet, setSheet] = createSignal<EventOccurrence | null>(null)
  const [draft, setDraft] = createSignal<EventDraft | null>(null)
  const [settings, setSettings] = createSignal<CalendarListing | null | undefined>(undefined)
  const [shifting, setShifting] = createSignal<{
    run: (scope: "this" | "following" | "all") => void
  } | null>(null)
  const writable = () => scoped().filter((calendar) => calendar.access.edit)
  const defaultCalendar = () =>
    writable().find((calendar) => calendar.id === search().calendar)?.id ?? writable()[0]?.id

  const startNew = (
    start?: Date,
    end?: Date,
    allDay = false,
    link?: { kind: EventLinkKind; id: string },
  ) => {
    if (writable().length === 0) return
    const from = start ?? newEventStart(anchor(), Date.now(), context.timeZone)
    setDraft({
      mode: "new",
      start: from,
      end: end ?? new Date(from.getTime() + 3_600_000),
      allDay,
      calendarId: defaultCalendar(),
      link,
    })
  }

  // `?new=1` opens the form once, and the address forgets it so a reload opens nothing.
  createEffect(
    on(
      () => [search().new, app.calendars() !== undefined] as const,
      ([asked, loaded]) => {
        if (asked === undefined || !loaded) return
        const [kind, id] = (query().get("link") ?? "").split(":")
        const link =
          (kind === "task" || kind === "doc" || kind === "thread") && id !== undefined && id !== ""
            ? { kind: kind as EventLinkKind, id }
            : undefined
        startNew(undefined, undefined, false, link)
        go({ new: undefined, link: undefined })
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
          () => context.queryClient.invalidateQueries({ queryKey: keys.events }),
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
    remembered(LIST_KEY) === null ? !isPhone() : remembered(LIST_KEY) === "open",
  )
  const toggleList = () => {
    const next = !listOpen()
    remember(LIST_KEY, next ? "open" : "closed")
    setListOpen(next)
  }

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

  const title = () => {
    const first = range().first
    if (view() === "month")
      return formatRange(
        anchor().slice(0, 7) + "-01",
        addDays(addDays(anchor().slice(0, 7) + "-01", 32).slice(0, 7) + "-01", -1),
        context.locale,
      )
    return formatRange(first, addDays(first, range().count - 1), context.locale)
  }
  const mayCreateCalendar = () => props.project === undefined

  return (
    <div class="cal-screen" data-list={listOpen() ? "open" : "closed"}>
      <div class="cal-toolbar">
        <div class="cal-toolbar-nav">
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
          <h2 class="cal-range" aria-live="polite">
            {title()}
          </h2>
        </div>
        <div class="cal-toolbar-actions">
          <SegmentedControl
            label={t("view")}
            value={view()}
            options={[
              { value: "month", label: t("month") },
              { value: "week", label: t("week") },
              { value: "day", label: t("day") },
              { value: "agenda", label: t("agenda") },
            ]}
            onChange={(next) => setView(next as CalendarView)}
          />
          <IconButton
            icon={listOpen() ? PanelLeftClose : PanelLeftOpen}
            label={listOpen() ? t("hideCalendars") : t("showCalendars")}
            aria-expanded={listOpen()}
            onClick={toggleList}
          />
          <Show when={writable().length > 0}>
            <Button variant="primary" icon={Plus} collapse onClick={() => startNew()}>
              {t("newEvent")}
            </Button>
          </Show>
        </div>
      </div>
      <Show when={missing()}>
        <EventMissing />
      </Show>
      <div class="cal-body">
        <Show when={listOpen()}>
          <Show when={app.calendars()} fallback={<Skeleton class="cal-list-skeleton" />}>
            {(calendars) => (
              <CalendarList
                calendars={props.project === undefined ? calendars() : scoped()}
                onSettings={setSettings}
                mayCreate={mayCreateCalendar()}
              />
            )}
          </Show>
        </Show>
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
