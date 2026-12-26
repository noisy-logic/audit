/**
 * Reminders on the test host, with the clock in the test's hands: each occurrence reminds each
 * attendee once, however often its job runs; one whose time passed while the server was down is
 * sent when it is back while its occurrence lasts, and not once it is over (the built-in calendar
 * sent it even then); a change queues the next one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Person } from "@audit/component-sdk/server"
import { REMINDER_JOB, type ReminderData } from "../src/reminders.ts"
import { type CalendarHost, eventInput, makeCalendarHost, member } from "./support/host.ts"

const ana = member("Ana")

let world: CalendarHost
let anaPerson: Person
let calendarId: string

const reminded = () =>
  world.host.sentNotifications
    .filter((notification) => notification.kind === "event_reminder")
    .map((notification) => notification.groupKey)

/** The reminder jobs queued, as their data. */
const queued = () =>
  world.host.jobQueue.filter((job) => job.name === REMINDER_JOB).map((job) => job.data)

/** Runs what is queued, as the queue would once the server is back. */
const runQueued = async () => {
  const due = world.host.jobQueue.splice(0)
  for (const job of due) await world.reminders.run(job.data)
}

beforeAll(async () => {
  world = await makeCalendarHost()
  world.host.people.add(ana)
  anaPerson = world.host.personFor(ana.id)
  calendarId = (await world.calendar.createCalendar(anaPerson, { name: "Ana's", color: "#336699" }))
    .id
})

beforeEach(() => {
  world.host.sentNotifications.length = 0
  world.host.jobQueue.length = 0
})

afterAll(() => world.host.close())

const create = (overrides: Parameters<typeof eventInput>[0]) =>
  world.calendar.createEvent(
    anaPerson,
    calendarId,
    eventInput({ attendees: [{ principalType: "user", principalId: ana.id }], ...overrides }),
  )

describe("a reminder due while the server was down", () => {
  test("is sent once when it is back, while its occurrence lasts", async () => {
    world.clock.now = new Date("2027-04-01T08:00:00Z")
    const event = await create({
      title: "Planning",
      startsAt: new Date("2027-04-01T09:00:00Z"),
      endsAt: new Date("2027-04-01T10:00:00Z"),
      reminders: [15],
    })
    const data: ReminderData = {
      eventId: event.eventId,
      startsAt: "2027-04-01T09:00:00.000Z",
      minutesBefore: 15,
    }
    expect(queued()).toEqual([data])

    // Down from 08:30 until 09:40: the job, overdue, runs as the server starts.
    world.clock.now = new Date("2027-04-01T09:40:00Z")
    await runQueued()
    expect(reminded()).toEqual([`event_reminder:${event.eventId}:${Date.parse(data.startsAt)}:15`])

    // Queued again (a restart while it ran, a retry): nobody is reminded twice.
    await world.reminders.run(data)
    expect(reminded()).toHaveLength(1)
  })

  test("is not sent once its occurrence is over, and the next one is queued", async () => {
    world.clock.now = new Date("2027-05-01T08:00:00Z")
    const series = await create({
      title: "Daily",
      startsAt: new Date("2027-05-01T09:00:00Z"),
      endsAt: new Date("2027-05-01T09:30:00Z"),
      rrule: "FREQ=DAILY;COUNT=3",
      reminders: [15],
    })
    world.host.jobQueue.length = 0

    // Back at 09:30 sharp: the first occurrence has just ended.
    world.clock.now = new Date("2027-05-01T09:30:00Z")
    await world.reminders.run({
      eventId: series.eventId,
      startsAt: "2027-05-01T09:00:00.000Z",
      minutesBefore: 15,
    })
    expect(reminded()).toEqual([])
    expect(queued()).toEqual([
      { eventId: series.eventId, startsAt: "2027-05-02T09:00:00.000Z", minutesBefore: 15 },
    ])
  })

  test("days late, reminds of the occurrence running now and of none in between", async () => {
    world.clock.now = new Date("2027-05-10T08:00:00Z")
    const series = await create({
      title: "Daily long",
      startsAt: new Date("2027-05-10T09:00:00Z"),
      endsAt: new Date("2027-05-10T09:30:00Z"),
      rrule: "FREQ=DAILY;COUNT=10",
      reminders: [15],
    })
    // Back on the third day, ten minutes into its occurrence.
    world.clock.now = new Date("2027-05-12T09:10:00Z")
    await runQueued()
    expect(queued()).toEqual([
      { eventId: series.eventId, startsAt: "2027-05-12T09:00:00.000Z", minutesBefore: 15 },
    ])
    await runQueued()
    expect(reminded()).toEqual([
      `event_reminder:${series.eventId}:${Date.parse("2027-05-12T09:00:00Z")}:15`,
    ])
    expect(queued()).toEqual([
      { eventId: series.eventId, startsAt: "2027-05-13T09:00:00.000Z", minutesBefore: 15 },
    ])
  })

  test("of an edited occurrence follows the edited time", async () => {
    world.clock.now = new Date("2027-06-01T08:00:00Z")
    const series = await create({
      title: "Weekly",
      startsAt: new Date("2027-06-01T09:00:00Z"),
      endsAt: new Date("2027-06-01T09:30:00Z"),
      rrule: "FREQ=WEEKLY;COUNT=2",
      reminders: [15],
    })
    // The second occurrence moves to the afternoon and lasts until 16:00.
    await world.calendar.updateEvent(anaPerson, series.eventId, {
      scope: "this",
      occurrenceStart: new Date("2027-06-08T09:00:00Z"),
      startsAt: new Date("2027-06-08T14:00:00Z"),
      endsAt: new Date("2027-06-08T16:00:00Z"),
      version: 1,
    })
    world.clock.now = new Date("2027-06-08T15:00:00Z")
    await world.reminders.run({
      eventId: series.eventId,
      startsAt: "2027-06-08T14:00:00.000Z",
      minutesBefore: 15,
    })
    expect(reminded()).toHaveLength(1)
  })
})

describe("reminders as the built-in calendar kept them", () => {
  test("creating an event with a reminder queues a reminder job", async () => {
    world.clock.now = new Date("2027-06-01T00:00:00Z")
    const event = await create({
      title: "Remind me",
      startsAt: new Date("2027-06-10T10:00:00Z"),
      endsAt: new Date("2027-06-10T11:00:00Z"),
      reminders: [15],
    })
    expect(world.host.jobQueue.map((job) => [job.data, job.startAfter])).toEqual([
      [
        { eventId: event.eventId, startsAt: "2027-06-10T10:00:00.000Z", minutesBefore: 15 },
        Date.parse("2027-06-10T09:45:00Z"),
      ],
    ])
  })

  test("an hourly series with a reminder schedules its next reminder", async () => {
    world.clock.now = new Date("2027-07-01T00:00:00Z")
    const startsAt = new Date("2027-07-02T00:00:00Z")
    const event = await create({
      startsAt,
      endsAt: new Date(startsAt.getTime() + 15 * 60 * 1000),
      rrule: "FREQ=HOURLY",
      reminders: [10],
    })
    expect(queued()).toEqual([
      { eventId: event.eventId, startsAt: startsAt.toISOString(), minutesBefore: 10 },
    ])
  })

  test("a reminder job run twice notifies each occurrence once", async () => {
    world.clock.now = new Date("2027-08-01T08:00:00Z")
    const series = await create({
      title: "Reminded",
      startsAt: new Date("2027-08-01T09:00:00Z"),
      endsAt: new Date("2027-08-01T09:30:00Z"),
      rrule: "FREQ=DAILY;COUNT=3",
      reminders: [15],
    })
    const run = (startsAt: string) =>
      world.reminders.run({ eventId: series.eventId, startsAt, minutesBefore: 15 })
    world.clock.now = new Date("2027-08-01T08:45:00Z")
    await run("2027-08-01T09:00:00.000Z")
    await run("2027-08-01T09:00:00.000Z")
    world.clock.now = new Date("2027-08-02T08:45:00Z")
    await run("2027-08-02T09:00:00.000Z")
    expect(reminded()).toEqual([
      `event_reminder:${series.eventId}:${Date.parse("2027-08-01T09:00:00Z")}:15`,
      `event_reminder:${series.eventId}:${Date.parse("2027-08-02T09:00:00Z")}:15`,
    ])
  })

  test("a deleted calendar's events remind nobody", async () => {
    world.clock.now = new Date("2027-09-01T08:00:00Z")
    const doomed = (
      await world.calendar.createCalendar(anaPerson, { name: "Doomed", color: "#336699" })
    ).id
    await world.calendar.createEvent(
      anaPerson,
      doomed,
      eventInput({
        startsAt: new Date("2027-09-01T09:00:00Z"),
        endsAt: new Date("2027-09-01T09:30:00Z"),
        attendees: [{ principalType: "user", principalId: ana.id }],
        reminders: [15],
      }),
    )
    await world.calendar.deleteCalendar(anaPerson, doomed)
    world.clock.now = new Date("2027-09-01T08:45:00Z")
    await runQueued()
    expect(reminded()).toEqual([])
  })
})
