/**
 * `rooms.availability`, the service Rooms offers other components. An author would publish this
 * file as a types package; `rooms-report` keeps its own copy, as a consumer outside this
 * repository would.
 */
import { serviceRef } from "@audit/component-sdk/server"

export interface Availability {
  /** Whether nobody booked `roomId` on `day` (`YYYY-MM-DD`). */
  readonly free: (roomId: string, day: string) => Promise<boolean>
  /** How many bookings there are on `day`, across rooms. */
  readonly bookingsOn: (day: string) => Promise<number>
}

export const availability = serviceRef<Availability>("rooms.availability", "1.2.0")
