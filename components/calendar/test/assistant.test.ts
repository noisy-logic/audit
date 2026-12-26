/**
 * What an assistant may do with the calendar, as plain functions on the test host: list the events
 * a person may see, propose an event in a calendar they may see, and make it once they accept,
 * with their rights checked again then.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createProposedEvent, listEventsAs, proposeEvent } from "../src/assistant.ts"
import { makeCalendarHost, member, type CalendarHost } from "./support/host.ts"

const ana = member("Ana")
const ben = member("Ben")

let world: CalendarHost
let calendarId: string

beforeAll(async () => {
  world = await makeCalendarHost()
  world.host.people.add(ana)
  world.host.people.add(ben)
  const anaPerson = world.host.personFor(ana.id)
  calendarId = (await world.calendar.createCalendar(anaPerson, { name: "Ana's", color: "#336699" }))
    .id
  await world.calendar.createEvent(anaPerson, calendarId, {
    title: "Weekly sync",
    startsAt: new Date("2027-03-01T09:00:00Z"),
    endsAt: new Date("2027-03-01T09:30:00Z"),
    allDay: false,
    timezone: "UTC",
    rrule: "FREQ=WEEKLY;COUNT=3",
    location: "",
    description: null,
    attendees: [],
    reminders: [],
  })
})

afterAll(() => world.host.close())

describe("listEventsAs", () => {
  test("lists each occurrence the person may see in the window, by start", async () => {
    const listed = await listEventsAs(world.calendar, ana.id, {
      from: "2027-03-01T00:00:00Z",
      to: "2027-03-31T00:00:00Z",
    })
    expect(listed.map((event) => [event.title, event.startsAt.toISOString()])).toEqual([
      ["Weekly sync", "2027-03-01T09:00:00.000Z"],
      ["Weekly sync", "2027-03-08T09:00:00.000Z"],
      ["Weekly sync", "2027-03-15T09:00:00.000Z"],
    ])
    // Ben was not invited and the calendar is Ana's own.
    expect(
      await listEventsAs(world.calendar, ben.id, {
        from: "2027-03-01T00:00:00Z",
        to: "2027-03-31T00:00:00Z",
      }),
    ).toEqual([])
  })

  test("refuses a window the model got wrong", async () => {
    const list = (from: string, to: string) => listEventsAs(world.calendar, ana.id, { from, to })
    await expect(list("next monday", "2027-03-31T00:00:00Z")).rejects.toMatchObject({
      field: "from",
    })
    await expect(list("2027-03-31T00:00:00Z", "2027-03-01T00:00:00Z")).rejects.toMatchObject({
      field: "to",
    })
    await expect(list("2027-01-01T00:00:00Z", "2029-01-01T00:00:00Z")).rejects.toMatchObject({
      field: "to",
    })
  })
})

describe("proposeEvent, then createProposedEvent", () => {
  const request = () => ({
    calendarId,
    title: "Planning",
    startsAt: "2027-03-02T10:00:00+01:00",
    endsAt: "2027-03-02T11:00:00+01:00",
  })

  test("a proposal makes nothing and shows the calendar by its name", async () => {
    const before = world.host.itemStore.size
    const proposal = await proposeEvent(world.calendar, ana.id, request())
    expect(proposal).toEqual({
      command: "event.create",
      input: {
        calendarId,
        title: "Planning",
        startsAt: "2027-03-02T09:00:00.000Z",
        endsAt: "2027-03-02T10:00:00.000Z",
      },
      preview: {
        summary: 'Create event "Planning"',
        fields: [
          { label: "Calendar", value: "Ana's" },
          { label: "Title", value: "Planning" },
          { label: "Starts", value: "2027-03-02T09:00:00.000Z" },
          { label: "Ends", value: "2027-03-02T10:00:00.000Z" },
        ],
      },
    })
    expect(world.host.itemStore.size).toBe(before)
  })

  test("a calendar the person may not see is not found, and bad input is refused", async () => {
    await expect(proposeEvent(world.calendar, ben.id, request())).rejects.toMatchObject({
      status: 404,
    })
    await expect(
      proposeEvent(world.calendar, ana.id, { ...request(), title: " " }),
    ).rejects.toMatchObject({ field: "title" })
    await expect(
      proposeEvent(world.calendar, ana.id, { ...request(), endsAt: "soon" }),
    ).rejects.toMatchObject({ field: "endsAt" })
  })

  test("accepting makes the event as the person", async () => {
    const proposal = await proposeEvent(world.calendar, ana.id, request())
    const made = await createProposedEvent(
      world.calendar,
      world.host.personFor(ana.id),
      proposal.input,
    )
    expect(made).toMatchObject({
      title: "Planning",
      startsAt: new Date("2027-03-02T09:00:00Z"),
      endsAt: new Date("2027-03-02T10:00:00Z"),
      timezone: "UTC",
      rrule: null,
      attendees: [],
      reminders: [],
    })
    expect(world.host.itemStore.get(made.eventId)?.createdBy).toBe(ana.id)
  })

  test("accepting is checked again: someone who may not write there makes nothing", async () => {
    const proposal = await proposeEvent(world.calendar, ana.id, request())
    const before = world.host.itemStore.size
    await expect(
      createProposedEvent(world.calendar, world.host.personFor(ben.id), proposal.input),
    ).rejects.toMatchObject({ status: 404 })
    expect(world.host.itemStore.size).toBe(before)
  })
})
