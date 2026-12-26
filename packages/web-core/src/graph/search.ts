/** The global graph's URL state, parsed in the route definition (kept light: it is in the app shell). */
import type { FolderId } from "@audit/domain/ids"

export interface GraphSearch {
  readonly types?: string | undefined
  readonly tag?: string | undefined
  /** Only what is inside this folder, at any depth (the folder chooser lists `moveTargets`). */
  readonly folder?: FolderId | undefined
  readonly from?: string | undefined
  readonly to?: string | undefined
}

export const searchText = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined

/** A `YYYY-MM-DD` day, or `undefined`. */
export const searchDay = (value: unknown): string | undefined => {
  const parsed = searchText(value)
  return parsed !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(parsed) ? parsed : undefined
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A folder id, or `undefined` for anything else (the server would refuse it). */
export const searchFolder = (value: unknown): FolderId | undefined => {
  const parsed = searchText(value)
  return parsed !== undefined && UUID.test(parsed) ? (parsed as FolderId) : undefined
}

export const parseGraphSearch = (raw: Record<string, unknown>): GraphSearch => ({
  types: searchText(raw["types"]),
  tag: searchText(raw["tag"]),
  folder: searchFolder(raw["folder"]),
  from: searchDay(raw["from"]),
  to: searchDay(raw["to"]),
})
