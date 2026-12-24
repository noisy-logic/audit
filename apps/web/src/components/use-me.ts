import { useQuery } from "@tanstack/react-query"
import { getRouteApi } from "@tanstack/react-router"
import { useState } from "react"
import type { Me } from "@audit/domain/identity/schema"
import { localDate } from "../lib/calendar.ts"
import { sessionQuery } from "../lib/queries.ts"

const appRoute = getRouteApi("/_app")

/** The signed-in user, kept fresh by the session query. Only valid under `_app`. */
export function useMe(): Me {
  const { me } = appRoute.useRouteContext()
  return useQuery(sessionQuery).data ?? me
}

/**
 * Today (`YYYY-MM-DD`) in the signed-in person's time zone, taken when the component mounts. Due
 * dates are days, so a task is overdue once its day is before this one. Without a session (tests),
 * the browser's zone.
 */
export function useToday(): string {
  const timezone = useQuery({ ...sessionQuery, select: (me) => me?.timezone }).data
  const [now] = useState(Date.now)
  return localDate(new Date(now), timezone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone)
}
