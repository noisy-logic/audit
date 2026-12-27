/**
 * The calendar's texts in English, Spanish (`i18n-es.ts`) and Brazilian Portuguese (`i18n-pt.ts`),
 * in the reader's language (`host.locale`, English otherwise). `{name}` marks a value.
 */
const en = {
  calendar: "Calendar",
  // Notices
  eventDeleted: "Event deleted",
  rsvpUpdated: "RSVP updated",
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
