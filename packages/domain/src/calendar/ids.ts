import { Schema } from "effect"
import { EntityId } from "../ids.ts"

export const CalendarId = EntityId.pipe(Schema.brand("CalendarId"))
export type CalendarId = typeof CalendarId.Type
export const EventId = EntityId.pipe(Schema.brand("EventId"))
export type EventId = typeof EventId.Type
