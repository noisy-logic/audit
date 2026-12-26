import { CalendarHttpApi } from "@audit/contracts/calendar/api"
import { apiCaller } from "../api.ts"

/** Calls the calendar's own API (`CalendarHttpApi`). */
export const callCalendarApi = apiCaller(CalendarHttpApi)
