/**
 * What core asks of the calendar's item types. An event opens on its day in the calendar and is
 * indexed by its description and location, its description's links being its references; a
 * calendar opens the calendar showing it (its project's for a project calendar). `[[name]]` names
 * an event series, and so does a plain `[[Title]]` no doc answers, also as an embed.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { store } from "./store.ts"
import { eventSearchText } from "./text.ts"

/** The most titles `host.items.titled` takes at once. */
const TITLES_PER_CALL = 100

export const defineItems = (host: ServerHost): void => {
  const db = store(host.db)

  host.items.define("event", {
    routes: async (ids) =>
      (await db.events(ids)).map((row) => ({
        id: row.id,
        href: `/?event=${row.id}&date=${row.startsAt.toISOString().slice(0, 10)}`,
        startsAt: row.startsAt,
      })),
    index: async (ids) => {
      const rows = await db.events(ids)
      const titles = new Map(
        (await host.items.details(rows.map((row) => row.id))).map((item) => [item.id, item.title]),
      )
      return rows.flatMap((row) => {
        const title = titles.get(row.id)
        return title === undefined
          ? []
          : [
              {
                id: row.id,
                title,
                text: eventSearchText(row.description, row.location),
                content: row.description,
              },
            ]
      })
    },
    // A series answers by its title; its edited occurrences do not.
    named: async (names) => {
      const titled = []
      for (let at = 0; at < names.length; at += TITLES_PER_CALL) {
        titled.push(...(await host.items.titled("event", names.slice(at, at + TITLES_PER_CALL))))
      }
      const series = new Set(
        (await db.events(titled.map((item) => item.id)))
          .filter((row) => row.recurrenceParentId === null)
          .map((row) => row.id),
      )
      return titled.flatMap((item) =>
        series.has(item.id) ? [{ id: item.id, name: item.title, title: item.title }] : [],
      )
    },
    namedByTitle: true,
  })

  host.items.define("calendar", {
    routes: async (ids) =>
      (await db.calendars(ids)).map((row) => ({
        id: row.id,
        href:
          row.projectId === null
            ? `/?calendar=${row.id}`
            : `/?project=${row.projectId}&calendar=${row.id}`,
      })),
  })
}
