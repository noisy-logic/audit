import { useQuery } from "@tanstack/react-query"
import { getRouteApi } from "@tanstack/react-router"
import { useState } from "react"
import type { Me } from "@audit/domain/identity/schema"
import { localDate } from "@audit/web-core/calendar/calendar"
import { sessionQuery } from "@audit/web-core/queries"

const appRoute = getRouteApi("/_app")

/** The signed-in user, kept fresh by the session query. Only valid under `_app`. */
export function useMe(): Me {
  const { me } = appRoute.useRouteContext()
  return useQuery(sessionQuery).data ?? me
}

/**
 * The signed-in person's time zone from their profile, which times are shown in. `undefined`
 * without a session (tests), which formats in the browser's zone.
 */
export function useTimeZone(): string | undefined {
  return useQuery({ ...sessionQuery, select: (me) => me?.timezone }).data
}

/**
 * Today (`YYYY-MM-DD`) in the signed-in person's time zone, taken when the component mounts. Due
 * dates are days, so a task is overdue once its day is before this one. Without a session (tests),
 * the browser's zone.
 */
export function useToday(): string {
  const timezone = useTimeZone()
  const [now] = useState(Date.now)
  return localDate(new Date(now), timezone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone)
}
