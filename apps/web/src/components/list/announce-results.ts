import { useLingui } from "@lingui/react/macro"
import { plural } from "@lingui/core/macro"
import { useEffect, useRef } from "react"
import { announce } from "@audit/web-core/announce"

/**
 * Says how many tasks a filter change left (board, list, My tasks), once the results for the new
 * filters are in. `filters` identifies the filters (any stable string); `count` is the number of
 * matching tasks, `undefined` while they load; `more` says the list holds only the first page of
 * them. The first load says nothing: only a change does.
 */
export const useAnnounceResults = (filters: string, count: number | undefined, more = false) => {
  const { t } = useLingui()
  const spoken = useRef(filters)
  useEffect(() => {
    if (count === undefined || spoken.current === filters) return
    spoken.current = filters
    announce(
      count === 0
        ? t`No tasks match these filters.`
        : more
          ? plural(count, {
              one: "# task shown, more can load",
              other: "# tasks shown, more can load",
            })
          : plural(count, { one: "# task matches", other: "# tasks match" }),
    )
  }, [filters, count, more, t])
}
