import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  createCalendar,
  createEvent,
  deleteEvent,
  updateEvent,
} from "@audit/application/calendar/commands"
import { listEvents } from "@audit/application/calendar/queries"
import { createProject, grantProjectAccess } from "@audit/application/projects/commands"
import type { ProjectId } from "@audit/domain/ids"
import type { CalendarId, EventId } from "@audit/domain/calendar/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, exitAs, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { Cause, Exit, Option } from "effect"

const roles = ["viewer", "commenter", "editor", "manager"] as const

let database: TestDatabase
let owner: Person
let people: Record<(typeof roles)[number] | "stranger", Person>
let projectId: ProjectId
let calendarId: CalendarId

const grant = (person: Person, role: (typeof roles)[number]) =>
  runAs(
    database,
    owner.actor,
  )(
    grantProjectAccess.execute({
      projectId,
      principalType: "user",
      principalId: person.userId,
      role,
    }),
  )

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  const asOwner = runAs(database, owner.actor)
  const project = await asOwner(
    createProject.execute({ key: "EVDEL", name: "Event deletes", visibility: "restricted" }),
  )
  projectId = project.id as ProjectId
  const calendar = await asOwner(
    createCalendar.execute({ name: "Shared", color: "#336699", projectId }),
  )
  calendarId = calendar.id as CalendarId
  const entries: Partial<typeof people> = {}
  for (const role of roles) {
    entries[role] = await addPerson(database, owner, role, "member")
    await grant(entries[role], role)
  }
  entries.stranger = await addPerson(database, owner, "stranger", "member")
  people = entries as typeof people
}, 60_000)

afterAll(() => database.drop())

const create = async (person: Person, rrule: string | null = null) => {
  const event = await runAs(
    database,
    person.actor,
  )(
    createEvent.execute({
      calendarId,
      title: "Planning",
      startsAt: new Date("2026-03-02T09:00:00Z"),
      endsAt: new Date("2026-03-02T10:00:00Z"),
      allDay: false,
      timezone: "UTC",
      rrule,
      location: "",
      description: null,
      attendees: [],
      reminders: [],
    }),
  )
  return event.eventId as EventId
}

/** The occurrences of `seriesId`, or of the overrides that replaced some of them. */
const occurrences = async () =>
  runAs(
    database,
    owner.actor,
  )(listEvents({ from: "2026-03-01T00:00:00Z", to: "2026-04-01T00:00:00Z" }))

const remove = async (person: Person, eventId: EventId) => {
  const target = (await occurrences()).find((occurrence) => occurrence.eventId === eventId)
  if (target === undefined) throw new Error("no such event")
  const exit = await exitAs(
    database,
    person.actor,
  )(deleteEvent.execute({ eventId, patch: { scope: "all", version: target.version } }))
  if (Exit.isSuccess(exit)) return "deleted"
  return Cause.findErrorOption(exit.cause).pipe(
    Option.map((error) => (error as { readonly _tag: string })._tag),
    Option.getOrElse(() => "defect"),
  )
}

test("an editor deletes their own event; another's needs a manager", async () => {
  expect(await remove(people.editor, await create(people.editor))).toBe("deleted")
  const others = await create(owner)
  expect({
    viewer: await remove(people.viewer, others),
    commenter: await remove(people.commenter, others),
    editor: await remove(people.editor, others),
    stranger: await remove(people.stranger, others),
    manager: await remove(people.manager, others),
  }).toEqual({
    viewer: "Forbidden",
    commenter: "Forbidden",
    editor: "Forbidden",
    stranger: "NotFound",
    manager: "deleted",
  })
})

test("someone who lost the editor role no longer deletes what they created", async () => {
  const former = await addPerson(database, owner, "former", "member")
  await grant(former, "editor")
  const own = await create(former)
  await grant(former, "commenter")
  expect(await remove(former, own)).toBe("Forbidden")
})

test("a changed occurrence belongs to whoever created the series", async () => {
  /** `person` moves the second occurrence, which gives it an event row of its own. */
  const change = async (person: Person, seriesId: EventId) => {
    const second = (await occurrences()).filter((entry) => entry.eventId === seriesId)[1]!
    const before = new Set((await occurrences()).map((entry) => entry.eventId))
    await runAs(
      database,
      person.actor,
    )(
      updateEvent.execute({
        eventId: seriesId,
        patch: {
          scope: "this",
          occurrenceStart: second.occurrenceStart,
          startsAt: new Date(second.startsAt.getTime() + 3_600_000),
          endsAt: new Date(second.endsAt.getTime() + 3_600_000),
          version: second.version,
        },
      }),
    )
    return (await occurrences()).find((entry) => !before.has(entry.eventId))!.eventId as EventId
  }
  // An editor who moved one occurrence of the owner's series cannot delete the series through it.
  const ownersSeries = await create(owner, "FREQ=WEEKLY;COUNT=3")
  expect(await remove(people.editor, await change(people.editor, ownersSeries))).toBe("Forbidden")
  // The editor's own series is theirs, also through an occurrence a manager moved.
  const editorsSeries = await create(people.editor, "FREQ=WEEKLY;COUNT=3")
  expect(await remove(people.editor, await change(people.manager, editorsSeries))).toBe("deleted")
})

test.each([
  ["a later occurrence", 1],
  ["the first occurrence", 0],
] as const)("changing a series from %s on does not change whose it is", async (_, index) => {
  /** `person` renames the occurrences from `index` on, which moves them to a series of their own. */
  const split = async (person: Person, seriesId: EventId) => {
    const target = (await occurrences()).filter((entry) => entry.eventId === seriesId)[index]!
    const before = new Set((await occurrences()).map((entry) => entry.eventId))
    await runAs(
      database,
      person.actor,
    )(
      updateEvent.execute({
        eventId: seriesId,
        patch: {
          scope: "following",
          occurrenceStart: target.occurrenceStart,
          title: "Renamed",
          version: target.version,
        },
      }),
    )
    return (await occurrences()).find((entry) => !before.has(entry.eventId))!.eventId as EventId
  }
  const ownersSeries = await create(owner, "FREQ=WEEKLY;COUNT=3")
  expect(await remove(people.editor, await split(people.editor, ownersSeries))).toBe("Forbidden")
  const editorsSeries = await create(people.editor, "FREQ=WEEKLY;COUNT=3")
  expect(await remove(people.editor, await split(people.manager, editorsSeries))).toBe("deleted")
})
