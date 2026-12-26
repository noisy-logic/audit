/**
 * Calendars and events as the calendar component makes them, through core's item commands and
 * without running it: for core's tests of items a component keeps outside any project (a person's
 * calendar and what is under it). Their pages, names and text come from the component itself;
 * tests of those run it (`components/calendar/test`).
 */
import { createItem, grantItem, removeItem, revokeItem } from "@audit/application/components/items"
import type { Actor } from "@audit/domain/actor"
import type { EntityId, UserId } from "@audit/domain/ids"
import type { WorkspaceRole } from "@audit/domain/roles"
import type { TestDatabase } from "./database.ts"
import { type Person, runAs } from "./fixtures.ts"

/** The calendar component acting for `person`, or as itself. */
const calendarActor = (person: Person | null): Actor => ({
  _tag: "component",
  componentId: "calendar",
  onBehalfOf: person === null ? null : (person.userId as UserId),
  role: person === null ? null : (person.role as WorkspaceRole),
  assistant: false,
})

/** A calendar of `owner`'s own, outside any project, which only they manage. */
export const personalCalendar = async (
  database: TestDatabase,
  owner: Person,
  title: string,
): Promise<EntityId> => {
  const id = await runAs(
    database,
    calendarActor(owner),
  )(createItem.execute({ type: "calendar", title, parentId: null, restricted: false }))
  await runAs(
    database,
    calendarActor(null),
  )(grantItem.execute({ itemId: id, to: { userId: owner.userId }, role: "manager" }))
  return id
}

/** An event in `calendarId`, made by `person`; `invitees` read it through a grant of their own. */
export const calendarEvent = async (
  database: TestDatabase,
  person: Person,
  calendarId: EntityId,
  title: string,
  invitees: ReadonlyArray<Person> = [],
): Promise<EntityId> => {
  const id = await runAs(
    database,
    calendarActor(person),
  )(createItem.execute({ type: "event", title, parentId: calendarId, restricted: false }))
  for (const invitee of invitees) {
    await runAs(
      database,
      calendarActor(null),
    )(grantItem.execute({ itemId: id, to: { userId: invitee.userId }, role: "viewer" }))
  }
  return id
}

/** Deletes one of them as `person` would through the calendar. */
export const deleteCalendarItem = (database: TestDatabase, person: Person, itemId: EntityId) =>
  runAs(database, calendarActor(person))(removeItem.execute({ itemId }))

/** Takes `invitee`'s own grant on one of them away, as the calendar does when they are uninvited. */
export const uninvite = (database: TestDatabase, itemId: EntityId, invitee: Person) =>
  runAs(
    database,
    calendarActor(null),
  )(revokeItem.execute({ itemId, from: { userId: invitee.userId as UserId } }))
