import type { QueryKey } from "@tanstack/query-core"

/**
 * What shows an entity inside notes: its link and mention chips (title, deleted) and its embed card.
 * Their clients subscribe to `entity:<id>` (`channel:<id>`) while a note shows them
 * (`linkedEntityScope`).
 */
export const linkedEntityKeys = (id: string): ReadonlyArray<QueryKey> => [
  ["entity-refs", id],
  ["doc", id, "embed"],
]
