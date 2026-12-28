/**
 * A calendar's name as lists, pickers and settings show it. Where another calendar the person sees
 * has the same name (a team's and a project's, both "Engineering"), it says what it belongs to.
 */
import type { CalendarListing } from "../types.ts"
import type { Translate } from "./i18n.ts"

export const calendarName = (
  calendar: CalendarListing,
  all: ReadonlyArray<CalendarListing>,
  t: Translate,
): string => {
  const name = calendar.name.trim().toLocaleLowerCase()
  if (
    !all.some((other) => other.id !== calendar.id && other.name.trim().toLocaleLowerCase() === name)
  )
    return calendar.name
  return t(
    calendar.teamId !== null ? "ofTeam" : calendar.projectId !== null ? "ofProject" : "ofPerson",
    { name: calendar.name },
  )
}
