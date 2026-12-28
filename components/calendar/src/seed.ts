/**
 * The calendar's demo data for `audit seed --demo`, made as the workspace's owner over the demo
 * workspace core made: a team calendar of theirs, one per project, and events across the coming
 * weeks, from a fixed seed so every run makes the same.
 */
import type { Person, ServerHost } from "@audit/component-sdk/server"
import type { CalendarService } from "./calendar.ts"

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
const EVENTS = 200
const EVENT_TITLES = [
  "Sprint review",
  "Design sync",
  "Budget check-in",
  "Customer call",
  "Release planning",
  "Retro",
  "Hiring panel",
  "Roadmap review",
  "Incident postmortem",
  "One on one",
]

/** A small deterministic generator (mulberry32). */
const generator = (seed: number) => {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
  const int = (below: number) => Math.floor(next() * below)
  const pick = <T>(list: ReadonlyArray<T>): T => list[int(list.length)] as T
  return { next, int, pick }
}

export const seedCalendar = async (
  host: ServerHost,
  calendar: CalendarService,
  owner: Person,
  now: Date,
): Promise<void> => {
  const random = generator(20240601)
  const people = (await host.people.search(owner.userId, "", 50)).filter(
    (person) => person.id !== owner.userId,
  )
  const calendarIds = [
    (await calendar.createCalendar(owner, { name: "Team calendar", color: "#3366ff" })).id,
  ]
  // Each project has one calendar: the one made when the project was, or made here the same way
  // (named after the project, a colour of its own) when the seed runs first.
  const projects = await host.projects.list(owner.userId)
  for (const project of projects) {
    await calendar.provisionProject(project.id, project.name, owner.userId)
  }
  const existing = await calendar.listCalendars(owner.userId)
  for (const project of projects) {
    const own = existing.find((found) => found.projectId === project.id)
    if (own !== undefined) calendarIds.push(own.id)
  }
  for (let index = 0; index < EVENTS; index++) {
    const startsAt = now.getTime() + (random.int(60) - 10) * DAY + (9 + random.int(8)) * HOUR
    const attendee = people.length > 0 && random.next() < 0.3 ? random.pick(people) : undefined
    await calendar.createEvent(owner, random.pick(calendarIds), {
      title: random.pick(EVENT_TITLES),
      startsAt: new Date(startsAt),
      endsAt: new Date(startsAt + HOUR),
      allDay: false,
      timezone: "UTC",
      rrule: null,
      location: "",
      description: null,
      attendees:
        attendee === undefined ? [] : [{ principalType: "user", principalId: attendee.id }],
      reminders: [10],
    })
  }
  host.log.info("Demo data made", { calendars: calendarIds.length, events: EVENTS })
}
