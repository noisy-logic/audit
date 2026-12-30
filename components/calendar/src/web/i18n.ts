/**
 * The calendar's texts in English, Spanish (`i18n-es.ts`) and Brazilian Portuguese (`i18n-pt.ts`),
 * in the reader's language (`host.locale`, English otherwise). `{name}` marks a value.
 */
const en = {
  calendar: "Calendar",
  // Notices
  eventDeleted: "Event deleted",
  rsvpUpdated: "Answer saved: {answer}",
  feedRegenerated: "Feed link regenerated",
  feedTurnedOff: "Feed link turned off",
  calendarDeleted: "Calendar deleted",
  linkCopied: "Link copied",
  copyFailed: "Could not copy the link.",
  refusedForbidden: "You don't have permission to do that.",
  refusedConflict: "This changed elsewhere. Reload and try again.",
  refusedOther: "Something went wrong",
  // Event menu
  open: "Open",
  rsvp: "RSVP",
  going: "Going",
  maybe: "Maybe",
  notGoing: "Not going",
  copyLink: "Copy link",
  more: "More",
  moreForEvent: "More for {title}",
  moreForPeriod: "More for these days",
  delete: "Delete",
  deleteTitle: "Delete “{title}”?",
  deleteEventDescription: "The event is removed from the calendar for everyone.",
  thisEvent: "This event",
  thisAndFollowing: "This and following events",
  allInSeries: "All events in the series",
  // Calendar menu
  settings: "Settings",
  importIcs: "Import .ics",
  regenerateFeed: "Regenerate feed link",
  regenerateFeedTitle: "Regenerate feed link?",
  regenerateFeedDescription: "The current feed link stops working.",
  regenerate: "Regenerate",
  turnOffFeed: "Turn off feed link",
  turnOffFeedTitle: "Turn off feed link?",
  turnOffFeedDescription: "The current feed link stops working until you generate a new one.",
  turnOff: "Turn off",
  deleteCalendarDescription: "Its events are deleted with it.",
  // The calendar's screens
  addPeople: "Add people or teams",
  addReminder: "Add a reminder",
  afterCount: "After a number of times",
  agenda: "Agenda",
  allDay: "All day",
  allOccurrences: "All occurrences",
  answers: "Answers",
  atStart: "When it starts",
  attendees: "Attendees",
  before: "{time} before",
  calendarActions: "Actions for {name}",
  calendarField: "Calendar",
  calendarSettings: "Calendar settings",
  calendars: "Calendars",
  cancel: "Cancel",
  color: "Colour",
  colorNumber: "Colour {number}",
  copy: "Copy",
  create: "Create",
  custom: "Custom rule",
  customColor: "Another colour",
  daily: "Every day",
  day: "Day",
  deleteRecurring: "Delete recurring event",
  deleteRecurringDescription: "Which events do you want to delete?",
  description: "Description",
  descriptionPlaceholder: "Agenda, notes, links…",
  due: "due",
  edit: "Edit",
  editEvent: "Edit event",
  editRecurring: "Edit recurring event",
  editRecurringDescription: "Which events does this change?",
  endBeforeStart: "The event ends before it starts.",
  endDate: "End date",
  endTime: "End time",
  ends: "Ends",
  endsRepeat: "Stops repeating",
  event: "Event",
  eventNotFound: "Event not found",
  eventNotFoundDescription: "It was deleted, or it is not shared with you.",
  feed: "Calendar feed",
  feedAddress: "Feed address",
  feedDescription:
    "Subscribe from another calendar app to see your events there. The address is shown once, when it is made.",
  feedOff: "You have no feed address.",
  feedOn: "Your feed address works. Make a new one to see it again; the old one stops.",
  nameNeeded: "Add a name.",
  titleNeeded: "Add a title.",
  hideCalendars: "Hide calendars",
  imported: "{count} events imported",
  justMe: "Just me",
  linked: "Scheduled for",
  linkedOnSave: "Linked when saved",
  location: "Location",
  makeFeed: "Make a feed address",
  mine: "My calendars",
  month: "Month",
  monthly: "Every month",
  moreCount: "+{count} more",
  name: "Name",
  never: "Never",
  newCalendar: "New calendar",
  newEvent: "New event",
  dailyNoteFor: "Daily note for {day}",
  dailyNoteFailed: "The daily note could not be opened.",
  hoursOfDay: "Hours of the day",
  next: "Next",
  noEvents: "Nothing planned",
  noEventsDescription: "Events and task due dates for these days show here.",
  notATime: "“{text}” is not a time; it stays {time}.",
  notAnswered: "Not answered",
  onDate: "On a date",
  onDays: "Repeats on",
  others: "Shared with me",
  previous: "Previous",
  projectCalendars: "Projects",
  readOnly: "You can see this calendar but not change it.",
  reminders: "Reminders",
  removeLink: "Remove {title}",
  repeat: "Repeat",
  repeatNone: "Does not repeat",
  rule: "Rule (RRULE)",
  save: "Save",
  scheduleEvent: "Schedule an event",
  showCalendars: "Show calendars",
  showTasks: "Task due dates",
  showTasksDescription: "Show the due dates of your projects' tasks beside events.",
  someone: "Someone",
  startDate: "Start date",
  startTime: "Start time",
  starts: "Starts",
  team: "Team",
  teamCalendars: "Teams",
  timeZone: "Time zone",
  times: "Times",
  title: "Title",
  today: "Today",
  chooseDate: "Go to a date",
  linkItem: "Link a task or doc",
  tomorrow: "Tomorrow",
  invitations: "Invitations",
  answerFor: "Your answer to “{title}”",
  answered: "{answer}: “{title}”",
  answerCleared: "Answer to “{title}” undone",
  undo: "Undo",
  eventsFailed: "Your events could not load",
  nothingSoon: "Nothing planned for today or tomorrow, and no invitations waiting.",
  until: "Until",
  view: "View",
  week: "Week",
  weekly: "Every week",
  when: "When",
  yearly: "Every year",
  yourAnswer: "Your answer",
  task: "Task",
  doc: "Doc",
  thread: "Thread",
  // The board from the keyboard, and its folded rows
  board: "Days and events",
  navHint: "Use the arrow keys to move between days and events, Enter to open one.",
  moveHintTimed:
    "Alt with an arrow moves the event 15 minutes or a day; Alt+Shift with Up or Down changes when it ends.",
  moveHintDays: "Alt with Left or Right moves the event a day.",
  movedTo: "Moved to {when}",
  endsAt: "Now ends {when}",
  eventAdded: "Event added, {when}",
  dueCount: "{count} tasks due",
  dueOne: "1 task due",
  discardTitle: "Discard changes?",
  discardText: "What you changed in this event will be lost.",
  discard: "Discard",
  ofTeam: "{name} (team)",
  ofProject: "{name} (project)",
  ofPerson: "{name} (personal)",
  calendarNamed: "Calendar: {name}",
  calendarCardDescription: "Its name and colour, as everyone in the project sees them.",
  dateField: "Date",
  notADate: "“{text}” is not a date.",
  dueOn: "due {day}",
  keyboard: "Calendar keys",
  keyArrows: "Move between days and events",
  keyMove: "Move the event",
  keyResize: "Change when the event ends",
  keyMenu: "The event's menu",
  keyToday: "Go to today",
  keyStep: "Next or previous",
  keyViews: "Month, week, day or agenda",
} satisfies Readonly<Record<string, string>>

export type TextKey = keyof typeof en

export type Table = { readonly [K in TextKey]: string }

export type Translate = (key: TextKey, values?: Readonly<Record<string, string | number>>) => string

/** Spanish and Portuguese load on first use, so a reader downloads one language only. */
const LOADERS: Readonly<Record<"es" | "pt", () => Promise<{ readonly table: Table }>>> = {
  es: () => import("./i18n-es.ts"),
  pt: () => import("./i18n-pt.ts"),
}

const loading = new Map<string, Promise<Table>>()

const languageOf = (locale: string): "en" | "es" | "pt" => {
  const language = locale.toLowerCase().split("-")[0]
  return language === "es" || language === "pt" ? language : "en"
}

/** The table for a locale: `es-*` and `pt-*` have their own, anything else reads English. */
export const loadTable = (locale: string): Promise<Table> => {
  const language = languageOf(locale)
  if (language === "en") return Promise.resolve(en)
  let table = loading.get(language)
  if (table === undefined) {
    table = LOADERS[language]().then((module) => module.table)
    loading.set(language, table)
  }
  return table
}

export const translator =
  (table: Table): Translate =>
  (key, values = {}) =>
    table[key].replace(/\{(\w+)\}/g, (match, name: string) =>
      name in values ? String(values[name]) : match,
    )

/** `t` in the reader's language, once its table has loaded. */
export const translatorFor = async (locale: string): Promise<Translate> =>
  translator(await loadTable(locale))
