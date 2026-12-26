/**
 * Calendar's demo data for `audit seed --demo`: a team calendar, one per project and events across
 * the coming weeks, from the seed's shared PRNG so every run makes the same.
 */
import { CurrentActor } from "@audit/domain/actor"
import type { CalendarId } from "@audit/domain/calendar/ids"
import { Effect } from "effect"
import type { DemoSeed } from "../dev/seed-demo.ts"
import { createCalendar, createEvent } from "./commands.ts"

const DAY = 24 * 60 * 60 * 1000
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

export const seedCalendar = ({ owner, random, people, projects, log }: DemoSeed) =>
  Effect.gen(function* () {
    const calendarIds: CalendarId[] = []
    const personal = yield* createCalendar.execute({ name: "Team calendar", color: "#3366ff" })
    calendarIds.push(personal.id)
    for (const project of projects) {
      const cal = yield* createCalendar.execute({
        name: "Project calendar",
        color: "#22aa66",
        projectId: project.id,
      })
      calendarIds.push(cal.id)
    }

    const now = Date.now()
    for (let index = 0; index < EVENTS; index++) {
      const startsAt = now + (random.int(60) - 10) * DAY + (9 + random.int(8)) * 60 * 60 * 1000
      const attendee = random.next() < 0.3 ? random.pick(people) : undefined
      yield* createEvent.execute({
        calendarId: random.pick(calendarIds),
        title: random.pick(EVENT_TITLES),
        startsAt: new Date(startsAt),
        endsAt: new Date(startsAt + 60 * 60 * 1000),
        allDay: false,
        timezone: "UTC",
        rrule: null,
        location: "",
        description: null,
        attendees:
          attendee === undefined ? [] : [{ principalType: "user", principalId: attendee.userId }],
        reminders: [10],
      })
    }
    yield* log(`events: ${EVENTS}`)
  }).pipe(Effect.provideService(CurrentActor, owner))
