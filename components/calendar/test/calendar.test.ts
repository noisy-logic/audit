/**
 * The calendar's own rules on the test host, ported from the built-in calendar's application
 * tests: recurrence in its time zone, changes and deletions of one, following or all occurrences,
 * who sees an event (its calendar's readers and its invitees), RSVPs, the iCal feed and export,
 * import and its limits, and what a change refuses. Rights by role, search, references and the
 * HTTP feed are in `server.test.ts`, on a real server.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Person } from "@audit/component-sdk/server"
import { createCalendarServer } from "../src/component.ts"
import { HttpError } from "../src/http/respond.ts"
import { Invalid } from "../src/http/validate.ts"
import { renderIcs, type IcsEvent } from "../src/ics.ts"
import type { EventInput, EventOccurrence } from "../src/types.ts"
import { type CalendarHost, eventInput, makeCalendarHost, member } from "./support/host.ts"

const olga = member("Olga", "owner")
const bob = member("Bob")
const carol = member("Carol")
const dana = member("Dana")
const frank = member("Frank")

let world: CalendarHost
let calendarId: string

const as = (user: { readonly id: string }): Person => world.host.personFor(user.id)

const WINDOW = { from: "2026-02-20T00:00:00Z", to: "2026-04-01T00:00:00Z" }

const listAs = (user: { readonly id: string }, range = WINDOW) =>
  world.calendar.occurrences(user.id, new Date(range.from), new Date(range.to))

const starts = (occurrences: ReadonlyArray<{ readonly startsAt: Date }>) =>
  occurrences.map((occurrence) => occurrence.startsAt.toISOString())

/** What a refused call answers: its status, code and field. */
const refusal = async (attempt: Promise<unknown>) => {
  try {
    await attempt
  } catch (error) {
    if (error instanceof HttpError) {
      return { status: error.status, code: error.code, field: error.field }
    }
    if (error instanceof Invalid) return { status: 400, code: "invalid", field: error.field }
    throw error
  }
  return "success"
}

const newCalendar = async (name: string, owner = olga) =>
  (await world.calendar.createCalendar(as(owner), { name, color: "#336699" })).id

const create = (cal: string, overrides: Partial<EventInput> = {}, owner = olga) =>
  world.calendar.createEvent(as(owner), cal, eventInput(overrides))

const inCalendar = async (cal: string, from: string, to: string) =>
  (await listAs(olga, { from, to })).filter((occurrence) => occurrence.calendarId === cal)

/** Every non-edited occurrence carries the series' version. */
const seriesVersion = async (seriesId: string) =>
  (await listAs(olga)).find((o) => o.eventId === seriesId && !o.isOverride)!.version

const feedOf = async (user: { readonly id: string }) => {
  const { url } = await world.feed.regenerate(user.id)
  const body = await world.feed.render(url.slice("/ical/".length, -".ics".length))
  if (body === undefined) throw new Error("no feed")
  return body
}

/** VEVENT components of an iCal body, as lists of content lines. */
const components = (body: string) =>
  body
    .split("BEGIN:VEVENT\r\n")
    .slice(1)
    .map((block) => block.split("END:VEVENT")[0]!.split("\r\n"))

const standup = (overrides: Partial<EventInput> = {}): Partial<EventInput> => ({
  title: "Standup",
  startsAt: new Date("2026-03-01T15:00:00Z"),
  endsAt: new Date("2026-03-01T15:30:00Z"),
  timezone: "America/New_York",
  rrule: "FREQ=WEEKLY;COUNT=4",
  ...overrides,
})

beforeAll(async () => {
  world = await makeCalendarHost()
  for (const person of [olga, bob, carol, dana, frank]) world.host.people.add(person)
  calendarId = await newCalendar("Work")
})

afterAll(() => world.host.close())

describe("recurrence", () => {
  test("weekly events keep local wall-clock time across the US DST change", async () => {
    await create(calendarId, standup())
    expect(starts(await listAs(olga))).toEqual([
      "2026-03-01T15:00:00.000Z",
      "2026-03-08T14:00:00.000Z",
      "2026-03-15T14:00:00.000Z",
      "2026-03-22T14:00:00.000Z",
    ])
  })

  test("scope this changes one occurrence and leaves the rest of the series alone", async () => {
    const occurrences = await listAs(olga)
    const target = occurrences.find((o) => o.startsAt.toISOString() === "2026-03-08T14:00:00.000Z")!
    await world.calendar.updateEvent(as(olga), target.eventId, {
      scope: "this",
      occurrenceStart: target.occurrenceStart,
      startsAt: new Date("2026-03-08T16:00:00Z"),
      endsAt: new Date("2026-03-08T16:30:00Z"),
      version: target.version,
    })
    const after = await listAs(olga)
    expect(starts(after)).toEqual([
      "2026-03-01T15:00:00.000Z",
      "2026-03-08T16:00:00.000Z",
      "2026-03-15T14:00:00.000Z",
      "2026-03-22T14:00:00.000Z",
    ])
    expect(after.map((o) => o.isOverride)).toEqual([false, true, false, false])
    expect(after[0]!.eventId).toBe(occurrences[0]!.eventId)
  })

  test("deleting the following occurrences ends the series before the chosen one", async () => {
    const occurrences = await listAs(olga)
    const cut = occurrences.find((o) => o.startsAt.toISOString() === "2026-03-15T14:00:00.000Z")!
    await world.calendar.deleteEvent(as(olga), cut.eventId, {
      scope: "following",
      occurrenceStart: cut.occurrenceStart,
      version: await seriesVersion(cut.eventId),
    })
    expect(starts(await listAs(olga))).toEqual([
      "2026-03-01T15:00:00.000Z",
      "2026-03-08T16:00:00.000Z",
    ])
  })

  test("scope all shifts the series and keeps its edited occurrences", async () => {
    const cal = await newCalendar("Scope all")
    await create(
      cal,
      standup({
        title: "Scope all",
        startsAt: new Date("2026-03-02T14:00:00Z"),
        endsAt: new Date("2026-03-02T14:30:00Z"),
      }),
    )
    const before = await inCalendar(cal, WINDOW.from, WINDOW.to)
    const mar9 = before.find((o) => o.startsAt.toISOString() === "2026-03-09T13:00:00.000Z")!
    await world.calendar.updateEvent(as(olga), mar9.eventId, {
      scope: "this",
      occurrenceStart: mar9.occurrenceStart,
      startsAt: new Date("2026-03-09T16:00:00Z"),
      endsAt: new Date("2026-03-09T16:30:00Z"),
      version: mar9.version,
    })
    const first = before[0]!
    await world.calendar.updateEvent(as(olga), first.eventId, {
      scope: "all",
      occurrenceStart: first.occurrenceStart,
      startsAt: new Date("2026-03-02T15:00:00Z"),
      endsAt: new Date("2026-03-02T15:30:00Z"),
      version: await seriesVersion(first.eventId),
    })
    const after = await inCalendar(cal, WINDOW.from, WINDOW.to)
    expect(starts(after)).toEqual([
      "2026-03-02T15:00:00.000Z",
      "2026-03-09T16:00:00.000Z",
      "2026-03-16T14:00:00.000Z",
      "2026-03-23T14:00:00.000Z",
    ])
    expect(after.map((o) => o.isOverride)).toEqual([false, true, false, false])
  })

  test("deleting one occurrence removes only that one", async () => {
    const cal = await newCalendar("Delete this")
    await create(cal, {
      title: "Daily",
      startsAt: new Date("2026-03-02T12:00:00Z"),
      endsAt: new Date("2026-03-02T12:30:00Z"),
      rrule: "FREQ=DAILY;COUNT=5",
    })
    const range = ["2026-03-01T00:00:00Z", "2026-03-10T00:00:00Z"] as const
    const mar4 = (await inCalendar(cal, ...range)).find(
      (o) => o.startsAt.toISOString() === "2026-03-04T12:00:00.000Z",
    )!
    await world.calendar.deleteEvent(as(olga), mar4.eventId, {
      scope: "this",
      occurrenceStart: mar4.occurrenceStart,
      version: mar4.version,
    })
    expect(starts(await inCalendar(cal, ...range))).toEqual([
      "2026-03-02T12:00:00.000Z",
      "2026-03-03T12:00:00.000Z",
      "2026-03-05T12:00:00.000Z",
      "2026-03-06T12:00:00.000Z",
    ])
  })

  test("a daily series in Europe/Berlin keeps 09:00 local across the 2026 DST change", async () => {
    const cal = await newCalendar("Berlin")
    await create(cal, {
      title: "Berlin daily",
      startsAt: new Date("2026-03-27T08:00:00Z"),
      endsAt: new Date("2026-03-27T08:30:00Z"),
      timezone: "Europe/Berlin",
      rrule: "FREQ=DAILY;COUNT=5",
    })
    expect(starts(await inCalendar(cal, "2026-03-26T00:00:00Z", "2026-04-01T00:00:00Z"))).toEqual([
      "2026-03-27T08:00:00.000Z",
      "2026-03-28T08:00:00.000Z",
      "2026-03-29T07:00:00.000Z",
      "2026-03-30T07:00:00.000Z",
      "2026-03-31T07:00:00.000Z",
    ])
  })

  test("a secondly or minutely rule without COUNT or UNTIL is refused", async () => {
    const cal = await newCalendar("Bounds")
    for (const rrule of ["FREQ=MINUTELY", "FREQ=SECONDLY;INTERVAL=5"]) {
      expect(await refusal(create(cal, { rrule }))).toMatchObject({ status: 400, field: "rrule" })
    }
    expect(await refusal(create(cal, { rrule: "FREQ=MINUTELY;COUNT=30" }))).toBe("success")
  })

  test("one series the rule library cannot expand leaves everyone's calendar working", async () => {
    const cal = await newCalendar("Broken")
    const good = await create(cal)
    const broken = await create(cal, { title: "Broken", rrule: "FREQ=DAILY;COUNT=3" })
    // Stored before rules were bounded: a long-running rule far from the window's start.
    await world.host.sql`
      update events set rrule = 'FREQ=MINUTELY', starts_at = '2000-01-01T00:00:00Z',
        ends_at = '2000-01-01T00:01:00Z'
      where id = ${broken.eventId}`
    const seen = await inCalendar(cal, "2026-03-01T00:00:00Z", "2026-03-08T00:00:00Z")
    expect(seen.map((o) => o.eventId)).toEqual([good.eventId])
  })

  test("an occurrence start that is not one of the series is refused", async () => {
    const cal = await newCalendar("Integrity")
    const series = await create(cal, { title: "Weekly", rrule: "FREQ=WEEKLY;COUNT=4" })
    const bogus = new Date("2026-03-04T09:00:00Z")
    expect(
      await refusal(
        world.calendar.updateEvent(as(olga), series.eventId, {
          scope: "this",
          occurrenceStart: bogus,
          title: "Ghost",
          version: 1,
        }),
      ),
    ).toMatchObject({ status: 400, field: "occurrenceStart" })
    expect(
      await refusal(
        world.calendar.deleteEvent(as(olga), series.eventId, {
          scope: "following",
          occurrenceStart: bogus,
          version: 1,
        }),
      ),
    ).toMatchObject({ status: 400, field: "occurrenceStart" })
    expect(starts(await inCalendar(cal, "2026-03-01T00:00:00Z", "2026-04-01T00:00:00Z"))).toEqual([
      "2026-03-02T09:00:00.000Z",
      "2026-03-09T09:00:00.000Z",
      "2026-03-16T09:00:00.000Z",
      "2026-03-23T09:00:00.000Z",
    ])
    // A real occurrence is still editable.
    expect(
      await refusal(
        world.calendar.updateEvent(as(olga), series.eventId, {
          scope: "this",
          occurrenceStart: new Date("2026-03-09T09:00:00Z"),
          title: "Moved",
          version: 1,
        }),
      ),
    ).toBe("success")
  })
})

describe("who sees an event", () => {
  test("a person without access to the calendar sees no occurrences, and their feed none", async () => {
    expect(await listAs(bob)).toEqual([])
    const feed = await feedOf(bob)
    expect(feed).not.toContain("BEGIN:VEVENT")
    expect(feed).not.toContain("Standup")
    expect(await feedOf(olga)).toContain("SUMMARY:Standup")
  })

  test("an invitee sees, answers, is told about, is reminded of, and loses an event in a calendar they cannot see", async () => {
    world.clock.now = new Date("2026-05-01T00:00:00Z")
    const cal = await newCalendar("Invitee calendar")
    await create(cal, {
      title: "Invited",
      startsAt: new Date("2026-05-10T09:00:00Z"),
      endsAt: new Date("2026-05-10T09:30:00Z"),
      rrule: "FREQ=DAILY;COUNT=2",
      reminders: [15],
      attendees: [{ principalType: "user", principalId: dana.id }],
    })
    const range = { from: "2026-05-09T00:00:00Z", to: "2026-05-12T00:00:00Z" }
    const invited = async () => (await listAs(dana, range)).filter((o) => o.title === "Invited")
    const seen = await invited()
    expect(starts(seen)).toEqual(["2026-05-10T09:00:00.000Z", "2026-05-11T09:00:00.000Z"])
    expect(await feedOf(dana)).toContain("SUMMARY:Invited")

    const series = seen[0]!
    await world.calendar.rsvp(as(dana), series.eventId, "accepted")
    const told = (kind: string) =>
      world.host.sentNotifications.filter((n) => n.kind === kind && n.userId === dana.id)
    expect(told("event_invited")).toHaveLength(1)

    world.clock.now = new Date("2026-05-10T08:45:00Z")
    await world.reminders.run({
      eventId: series.eventId,
      startsAt: "2026-05-10T09:00:00.000Z",
      minutesBefore: 15,
    })
    expect(told("event_reminder")).toHaveLength(1)

    await world.calendar.updateEvent(as(olga), series.eventId, {
      scope: "all",
      occurrenceStart: series.occurrenceStart,
      attendees: [],
      version: series.version,
    })
    expect(await invited()).toEqual([])
    expect(await feedOf(dana)).not.toContain("Invited")
    expect(await refusal(world.calendar.rsvp(as(dana), series.eventId, "declined"))).toEqual({
      status: 404,
      code: "not_found",
      field: undefined,
    })
  })

  test("an invitee without access to the calendar sees a moved occurrence at its new time", async () => {
    const cal = await newCalendar("Moved occurrence calendar")
    await create(cal, {
      title: "Moved",
      startsAt: new Date("2026-07-10T09:00:00Z"),
      endsAt: new Date("2026-07-10T09:30:00Z"),
      rrule: "FREQ=DAILY;COUNT=2",
      attendees: [{ principalType: "user", principalId: frank.id }],
    })
    const range = { from: "2026-07-09T00:00:00Z", to: "2026-07-13T00:00:00Z" }
    const second = (await listAs(olga, range)).find(
      (o) => o.title === "Moved" && o.startsAt.toISOString() === "2026-07-11T09:00:00.000Z",
    )!
    await world.calendar.updateEvent(as(olga), second.eventId, {
      scope: "this",
      occurrenceStart: second.occurrenceStart,
      startsAt: new Date("2026-07-11T15:00:00Z"),
      endsAt: new Date("2026-07-11T15:30:00Z"),
      version: second.version,
    })
    const seen = (await listAs(frank, range)).filter((o) => o.title === "Moved")
    expect(starts(seen)).toEqual(["2026-07-10T09:00:00.000Z", "2026-07-11T15:00:00.000Z"])
  })

  test("deleting a calendar takes its events from lists, feeds and edits", async () => {
    const erin = member("Erin")
    world.host.people.add(erin)
    const cal = await newCalendar("Doomed calendar")
    await create(cal, {
      title: "Doomedmeeting",
      startsAt: new Date("2026-06-10T09:00:00Z"),
      endsAt: new Date("2026-06-10T09:30:00Z"),
      rrule: "FREQ=DAILY;COUNT=2",
      attendees: [{ principalType: "user", principalId: erin.id }],
    })
    const range = { from: "2026-06-09T00:00:00Z", to: "2026-06-12T00:00:00Z" }
    const doomed = async (user: { readonly id: string }) =>
      (await listAs(user, range)).filter((o) => o.title === "Doomedmeeting")
    const second = (await doomed(olga))[1]!
    await world.calendar.updateEvent(as(olga), second.eventId, {
      scope: "this",
      occurrenceStart: second.occurrenceStart,
      startsAt: new Date("2026-06-11T15:00:00Z"),
      endsAt: new Date("2026-06-11T15:30:00Z"),
      version: second.version,
    })
    const series = (await doomed(olga)).find((o) => !o.isOverride)!
    expect(await doomed(erin)).toHaveLength(2)

    await world.calendar.deleteCalendar(as(olga), cal)

    expect(await doomed(olga)).toEqual([])
    expect(await doomed(erin)).toEqual([])
    expect(await feedOf(olga)).not.toContain("Doomedmeeting")
    expect(await feedOf(erin)).not.toContain("Doomedmeeting")
    expect(
      await refusal(
        world.calendar.updateEvent(as(olga), series.eventId, {
          scope: "all",
          title: "Revived",
          version: series.version,
        }),
      ),
    ).toMatchObject({ status: 404 })
  })
})

const responses = (occurrence: EventOccurrence) =>
  Object.fromEntries(occurrence.attendees.map((a) => [a.principalId, a.response]))

describe("answers", () => {
  const range = { from: "2027-05-01T00:00:00Z", to: "2027-06-01T00:00:00Z" }

  test("only an invitee answers; anyone else is refused", async () => {
    const cal = await newCalendar("Review")
    const review = await create(cal, {
      title: "Review",
      attendees: [{ principalType: "user", principalId: carol.id }],
    })
    await world.calendar.rsvp(as(carol), review.eventId, "accepted")
    // Olga reads it but is not invited; Bob does not even see it.
    expect(await refusal(world.calendar.rsvp(as(olga), review.eventId, "accepted"))).toEqual({
      status: 403,
      code: "forbidden",
      field: undefined,
    })
    expect(await refusal(world.calendar.rsvp(as(bob), review.eventId, "accepted"))).toMatchObject({
      status: 404,
    })
  })

  test("a title-only edit that resends the attendees keeps their answers", async () => {
    const cal = await newCalendar("RSVP keep")
    const event = await create(cal, {
      title: "Keep RSVP",
      startsAt: new Date("2027-05-03T10:00:00Z"),
      endsAt: new Date("2027-05-03T11:00:00Z"),
      attendees: [{ principalType: "user", principalId: carol.id }],
    })
    await world.calendar.rsvp(as(carol), event.eventId, "accepted")
    await world.calendar.updateEvent(as(olga), event.eventId, {
      scope: "all",
      title: "Keep RSVP renamed",
      attendees: [
        { principalType: "user", principalId: carol.id },
        { principalType: "user", principalId: bob.id },
      ],
      version: event.version,
    })
    const after = (await listAs(olga, range)).find((o) => o.title === "Keep RSVP renamed")!
    expect(responses(after)).toEqual({ [carol.id]: "accepted", [bob.id]: "needs_action" })
  })

  test("splitting a series from one occurrence on carries the answers over", async () => {
    const cal = await newCalendar("RSVP split")
    await create(cal, {
      title: "Split RSVP",
      startsAt: new Date("2027-05-10T10:00:00Z"),
      endsAt: new Date("2027-05-10T11:00:00Z"),
      rrule: "FREQ=DAILY;COUNT=4",
      attendees: [{ principalType: "user", principalId: carol.id }],
    })
    const occurrences = (await listAs(olga, range)).filter((o) => o.title === "Split RSVP")
    await world.calendar.rsvp(as(carol), occurrences[0]!.eventId, "tentative")
    const third = occurrences[2]!
    await world.calendar.updateEvent(as(olga), third.eventId, {
      scope: "following",
      occurrenceStart: third.occurrenceStart,
      title: "Split RSVP later",
      version: third.version,
    })
    const later = (await listAs(olga, range)).find((o) => o.title === "Split RSVP later")!
    expect(later.eventId).not.toBe(third.eventId)
    expect(responses(later)).toEqual({ [carol.id]: "tentative" })
  })

  test("answering a hidden event is refused as answering a missing one", async () => {
    const hidden = await create(
      await newCalendar("Carol private", carol),
      {
        title: "Carol only",
        startsAt: new Date("2027-07-01T10:00:00Z"),
        endsAt: new Date("2027-07-01T11:00:00Z"),
      },
      carol,
    )
    const missing = "0190a000-0000-7000-8000-000000000000"
    expect(await refusal(world.calendar.rsvp(as(olga), hidden.eventId, "accepted"))).toEqual(
      await refusal(world.calendar.rsvp(as(olga), missing, "accepted")),
    )
  })
})

describe("attendees and reminders", () => {
  test("an attendee or reminder listed twice is kept once", async () => {
    const cal = await newCalendar("Twice")
    const bobAttendee = { principalType: "user" as const, principalId: bob.id }
    const event = await create(cal, {
      title: "Twice",
      attendees: [bobAttendee, bobAttendee],
      reminders: [15, 15],
    })
    const seen = (await listAs(bob, { from: "2026-03-01T00:00:00Z", to: "2026-03-05T00:00:00Z" }))
      .filter((o) => o.eventId === event.eventId)
      .at(0)
    expect(seen?.attendees).toEqual([{ ...bobAttendee, response: "needs_action" }])
    expect(seen?.reminders).toEqual([15])
    expect(
      await refusal(
        world.calendar.updateEvent(as(olga), event.eventId, {
          scope: "all",
          attendees: [bobAttendee, bobAttendee],
          reminders: [30, 30],
          version: seen!.version,
        }),
      ),
    ).toBe("success")
  })

  test("an attendee naming nobody active is refused, whoever it names", async () => {
    const cal = await newCalendar("Invites")
    const leaver = member("Leaver")
    world.host.people.add(leaver)
    world.host.people.remove(leaver.id)
    const invite = (principalId: string) =>
      refusal(create(cal, { attendees: [{ principalType: "user", principalId }] }))
    const unknown = { status: 400, field: "attendees" }
    expect(await invite("0190a000-0000-7000-8000-00000000beef")).toMatchObject(unknown)
    expect(await invite(leaver.id)).toMatchObject(unknown)
    expect(await invite(bob.id)).toBe("success")
  })
})

describe("iCal", () => {
  test("the feed carries a series with RRULE and EXDATE, and its edited occurrence", async () => {
    const cal = await newCalendar("Feed")
    await create(
      cal,
      standup({
        title: "Feed series",
        startsAt: new Date("2026-03-02T14:00:00Z"),
        endsAt: new Date("2026-03-02T14:30:00Z"),
      }),
    )
    const occurrences = await inCalendar(cal, WINDOW.from, WINDOW.to)
    const mar9 = occurrences.find((o) => o.startsAt.toISOString() === "2026-03-09T13:00:00.000Z")!
    await world.calendar.deleteEvent(as(olga), mar9.eventId, {
      scope: "this",
      occurrenceStart: mar9.occurrenceStart,
      version: mar9.version,
    })
    const mar16 = (await inCalendar(cal, WINDOW.from, WINDOW.to)).find(
      (o) => o.startsAt.toISOString() === "2026-03-16T13:00:00.000Z",
    )!
    await world.calendar.updateEvent(as(olga), mar16.eventId, {
      scope: "this",
      occurrenceStart: mar16.occurrenceStart,
      startsAt: new Date("2026-03-16T17:00:00Z"),
      endsAt: new Date("2026-03-16T17:30:00Z"),
      version: mar16.version,
    })
    const uid = `${occurrences[0]!.eventId}@audit`
    const parts = components(await feedOf(olga)).filter((lines) => lines.includes(`UID:${uid}`))
    expect(parts).toHaveLength(2)
    const [master, override] = parts as [string[], string[]]
    expect(master).toContain("DTSTART;TZID=America/New_York:20260302T090000")
    expect(master).toContain("RRULE:FREQ=WEEKLY;COUNT=4")
    expect(master).toContain("EXDATE;TZID=America/New_York:20260309T090000")
    expect(override).toContain("RECURRENCE-ID;TZID=America/New_York:20260316T090000")
    expect(override).toContain("DTSTART;TZID=America/New_York:20260316T130000")
  })

  test("export then import reproduces three months of occurrences", async () => {
    const source = await newCalendar("Round trip source")
    const target = await newCalendar("Round trip target")
    await create(
      source,
      standup({
        title: "RT series",
        startsAt: new Date("2026-03-02T14:00:00Z"),
        endsAt: new Date("2026-03-02T14:30:00Z"),
        rrule: "FREQ=WEEKLY;COUNT=12",
      }),
    )
    const range = ["2026-03-01T00:00:00Z", "2026-06-01T00:00:00Z"] as const
    const at = async (iso: string) =>
      (await inCalendar(source, ...range)).find((o) => o.startsAt.toISOString() === iso)!
    const apr6 = await at("2026-04-06T13:00:00.000Z")
    await world.calendar.deleteEvent(as(olga), apr6.eventId, {
      scope: "this",
      occurrenceStart: apr6.occurrenceStart,
      version: apr6.version,
    })
    const mar23 = await at("2026-03-23T13:00:00.000Z")
    await world.calendar.updateEvent(as(olga), mar23.eventId, {
      scope: "this",
      occurrenceStart: mar23.occurrenceStart,
      title: "RT moved",
      startsAt: new Date("2026-03-24T15:00:00Z"),
      endsAt: new Date("2026-03-24T15:30:00Z"),
      version: mar23.version,
    })
    await create(source, {
      title: "RT allday",
      startsAt: new Date("2026-04-10T00:00:00Z"),
      endsAt: new Date("2026-04-11T00:00:00Z"),
      allDay: true,
    })
    const ics = await world.feed.exportCalendar(olga.id, source)
    await world.calendar.importIcs(as(olga), target, ics)
    const keys = async (cal: string) =>
      (await inCalendar(cal, ...range)).map(
        (o) =>
          `${o.startsAt.toISOString()}|${o.endsAt.toISOString()}|${o.title}|${o.allDay}|${o.isOverride}`,
      )
    const kept = await keys(source)
    expect(kept).toHaveLength(12)
    expect(await keys(target)).toEqual(kept)
  })

  test("importing a document makes the events it holds", async () => {
    const cal = await newCalendar("Import")
    const result = await world.calendar.importIcs(
      as(olga),
      cal,
      calendarOf(vevent("imported-1@test", timed("Imported", "20260310T100000Z"))),
    )
    expect(result.imported).toBe(1)
    expect((await inCalendar(cal, WINDOW.from, WINDOW.to)).map((o) => o.title)).toEqual([
      "Imported",
    ])
  })

  describe("output escaping", () => {
    const base: IcsEvent = {
      uid: "series-1@audit",
      title: "Standup",
      location: "",
      allDay: false,
      timezone: "UTC",
      startsAt: new Date("2026-03-02T09:00:00Z"),
      endsAt: new Date("2026-03-02T09:30:00Z"),
      rrule: "FREQ=DAILY;COUNT=3",
      exdates: [],
      recurrence: null,
    }
    const render = (overrides: Partial<IcsEvent>) =>
      renderIcs([{ ...base, ...overrides }], new Date("2026-01-01T00:00:00Z"))
    // Unfolds continuation lines, then splits into content lines.
    const lines = (body: string) => body.replace(/\r\n /g, "").split("\r\n")

    test("a title with CR, LF or semicolons is escaped and adds no property line", () => {
      const body = render({ title: "Team\rATTENDEE:mailto:x@evil\r\nLOCATION:evil;ok\\n,end" })
      const content = lines(body)
      expect(content).toContain(
        "SUMMARY:Team\\nATTENDEE:mailto:x@evil\\nLOCATION:evil\\;ok\\\\n\\,end",
      )
      expect(content.some((l) => l.startsWith("ATTENDEE"))).toBe(false)
      expect(content.some((l) => l.startsWith("LOCATION"))).toBe(false)
      expect(body).not.toMatch(/\r(?!\n)/)
    })

    test("a location with a lone CR cannot break the content line", () => {
      const content = lines(render({ location: "Room 1\rX-EVIL:1" }))
      expect(content).toContain("LOCATION:Room 1\\nX-EVIL:1")
      expect(content.some((l) => l.startsWith("X-EVIL"))).toBe(false)
    })

    test("an RRULE holding a newline or a foreign property is not written", () => {
      const injected = lines(render({ rrule: "FREQ=DAILY;COUNT=3\r\nATTENDEE:mailto:x@evil" }))
      expect(injected.some((l) => l.startsWith("RRULE"))).toBe(false)
      expect(injected.some((l) => l.startsWith("ATTENDEE"))).toBe(false)
      expect(injected).toContain("SUMMARY:Standup")
      const spaced = lines(render({ rrule: "FREQ=DAILY;COUNT=3 X=1" }))
      expect(spaced.some((l) => l.startsWith("RRULE"))).toBe(false)
      expect(lines(render({ rrule: "BYDAY=MO" })).some((l) => l.startsWith("RRULE"))).toBe(false)
    })

    test("a valid weekly or monthly rule is written unchanged", () => {
      const weekly = "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261231T000000Z"
      const monthly = "FREQ=MONTHLY;BYDAY=+1MO;COUNT=6"
      const lastDay = "FREQ=MONTHLY;BYMONTHDAY=-1;INTERVAL=2"
      expect(lines(render({ rrule: weekly }))).toContain(`RRULE:${weekly}`)
      expect(lines(render({ rrule: monthly }))).toContain(`RRULE:${monthly}`)
      expect(lines(render({ rrule: lastDay }))).toContain(`RRULE:${lastDay}`)
      expect(lines(render({ rrule: "FREQ=weekly;BYDAY=mo" }))).toContain(
        "RRULE:FREQ=WEEKLY;BYDAY=MO",
      )
    })
  })

  describe("import limits", () => {
    /** An import refused as a whole: nothing of it is kept. */
    const refused = async (ics: string) => {
      const cal = await newCalendar("Import limits")
      const outcome = await refusal(world.calendar.importIcs(as(olga), cal, ics))
      const [row] = await world.host.sql`
        select count(*)::int as n from events where calendar_id = ${cal}`
      expect(row.n).toBe(0)
      return outcome
    }
    const invalidIcs = { status: 400, field: "ics" }

    test("an import with more than 1,000 events is refused", async () => {
      const events = Array.from({ length: 1001 }, (_, i) => vevent(`many-${i}`, timed("Many")))
      expect(await refused(calendarOf(events.flat()))).toMatchObject(invalidIcs)
    })

    test("an event with an empty or overlong title is refused", async () => {
      for (const title of ["", "x".repeat(301)]) {
        expect(await refused(calendarOf(vevent("title", timed(title))))).toMatchObject(invalidIcs)
      }
    })

    test("an event with more than 1,000 excluded dates is refused", async () => {
      const exdates = Array.from({ length: 1001 }, (_, i) =>
        new Date(Date.UTC(2027, 7, 10 + i, 10)).toISOString().replaceAll(/[-:]|\.\d{3}/g, ""),
      )
      const lines = [...timed("Daily"), "RRULE:FREQ=DAILY", `EXDATE:${exdates.join(",")}`]
      expect(await refused(calendarOf(vevent("exdates", lines)))).toMatchObject(invalidIcs)
    })

    test("an out-of-range date is refused instead of failing or rolling over", async () => {
      for (const start of ["20271345T100000Z", "20270231T100000Z", "20270231"]) {
        expect(await refused(calendarOf(vevent("date", timed("Bad date", start))))).toMatchObject(
          invalidIcs,
        )
      }
    })
  })
})

describe("announcements", () => {
  test("a project calendar made is announced to the readers of its item", async () => {
    const started = await makeCalendarHost()
    try {
      started.host.people.add(olga)
      await started.host.start(createCalendarServer())
      const projectId = "0190a000-0000-7000-8000-0000000c0de1"
      // The test host keeps no projects; the calendar's row points at one.
      await started.host.sql`insert into public.projects (id) values (${projectId})`
      const made = await started.host.call(olga, "POST", "/calendars", {
        body: { name: "Releases", color: "#336699", projectId },
      })
      expect(made.status).toBe(201)
      const { id } = (await made.json()) as { id: string }
      expect(started.host.published).toEqual([
        {
          audience: { to: "readers", itemId: id },
          userId: null,
          topic: "calendar",
          data: { kind: "created", calendarId: id },
        },
      ])
    } finally {
      await started.host.close()
    }
  })
})

describe("project calendars", () => {
  test("carry their project's name, live, until a person names them, each in its own colour", async () => {
    const started = await makeCalendarHost()
    try {
      started.host.people.add(olga)
      const person = started.host.personFor(olga.id)
      const ids = ["0190a000-0000-7000-8000-0000000c0de2", "0190a000-0000-7000-8000-0000000c0de3"]
      for (const id of ids) await started.host.sql`insert into public.projects (id) values (${id})`
      const names = new Map([
        [ids[0] as string, "Engineering"],
        [ids[1] as string, "Marketing"],
      ])
      // The test host keeps no projects: this one lists the two, by their names of the moment.
      Object.assign(started.host.projects, {
        list: async () =>
          ids.map((id) => ({
            id,
            slug: (names.get(id) ?? "").toLowerCase(),
            name: names.get(id) ?? "",
            archived: false,
            defaultBoardId: null,
          })),
      })
      for (const id of ids) {
        await started.calendar.provisionProject(id, names.get(id) ?? "", olga.id)
      }
      // Made before this rule, as the demo data did: shows its project's name too, unchanged.
      const legacy = await started.calendar.createCalendar(person, {
        name: "Project calendar",
        color: "#22aa66",
        projectId: ids[1] as string,
      })
      const listed = async () =>
        new Map(
          (await started.calendar.listCalendars(olga.id)).map((one) => [one.id, one] as const),
        )
      const first = await listed()
      const provisioned = [...first.values()].filter((one) => one.id !== legacy.id)
      expect(provisioned.map((one) => one.name).toSorted()).toEqual(["Engineering", "Marketing"])
      // Three colours, the old demo green among none of them: it was nobody's choice.
      const colors = [...first.values()].map((one) => one.color)
      expect(new Set(colors).size).toBe(3)
      expect(colors).not.toContain("#22aa66")
      expect(first.get(legacy.id)?.name).toBe("Marketing")

      // The project is renamed: its calendar follows.
      names.set(ids[0] as string, "Platform")
      const engineering = provisioned.find((one) => one.projectId === ids[0])
      expect((await listed()).get(engineering?.id ?? "")?.name).toBe("Platform")

      // A person names it: their name stays through the next rename.
      await started.calendar.updateCalendar(person, engineering?.id ?? "", {
        name: "Launches",
        version: engineering?.version ?? 0,
      })
      names.set(ids[0] as string, "Core platform")
      expect((await listed()).get(engineering?.id ?? "")?.name).toBe("Launches")
    } finally {
      await started.host.close()
    }
  })
})

function vevent(uid: string, lines: ReadonlyArray<string>) {
  return ["BEGIN:VEVENT", `UID:${uid}`, "DTSTAMP:20260301T000000Z", ...lines, "END:VEVENT"]
}

function calendarOf(events: ReadonlyArray<string>) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    ...events,
    "END:VCALENDAR",
    "",
  ].join("\r\n")
}

function timed(title: string, start = "20270810T100000Z") {
  return [`DTSTART:${start}`, "DTEND:20270810T110000Z", `SUMMARY:${title}`]
}
