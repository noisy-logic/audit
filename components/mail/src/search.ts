/**
 * Search over stored mail. Free words are matched with Postgres full text (`simple`
 * configuration, so every language is matched word by word, each word as a prefix) over subject,
 * sender and body; "quoted phrases" as phrases. Operators narrow it down:
 * `from:` `to:` (to and cc) `subject:` `has:attachment` `is:unread` `is:read` `is:starred`
 * `in:<role>` `before:YYYY-MM-DD` (earlier than that day) `after:YYYY-MM-DD` (that day or later).
 * Values may be quoted. An unknown operator, or one with a value it does not take, is searched as
 * text. Only the person's own accounts are searched.
 */
import type { ComponentQueries } from "@audit/component-sdk/server"
import type { Cursor } from "./http/respond.ts"
import { type MessageRow, SUMMARY_COLUMNS } from "./store/messages.ts"

const words = (text: string): Array<string> =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => word.slice(0, 60))

/** `word:* & word:*` from free text; null when it has no words. Words are letters and digits only. */
const prefixQuery = (text: string): string | null => {
  const found = words(text).slice(0, 10)
  return found.length === 0 ? null : found.map((word) => `${word}:*`).join(" & ")
}

const ROLES = new Set(["inbox", "sent", "drafts", "archive", "trash", "junk"])

export type SearchFilter =
  | { readonly kind: "from" | "to" | "subject"; readonly value: string }
  | { readonly kind: "has_attachment" | "unread" | "read" | "starred" }
  | { readonly kind: "in"; readonly role: string }
  | { readonly kind: "before" | "after"; readonly date: Date }

export interface ParsedSearch {
  /** Free text, matched as prefixes. */
  readonly text: string
  readonly phrases: ReadonlyArray<string>
  readonly filters: ReadonlyArray<SearchFilter>
}

const dayOf = (value: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date
}

const filterOf = (key: string, value: string): SearchFilter | null => {
  switch (key) {
    case "from":
    case "to":
    case "subject":
      return value.trim() === "" ? null : { kind: key, value: value.trim().slice(0, 200) }
    case "has":
      return value === "attachment" ? { kind: "has_attachment" } : null
    case "is":
      return value === "unread" || value === "read" || value === "starred" ? { kind: value } : null
    case "in":
      return ROLES.has(value) ? { kind: "in", role: value } : null
    case "before":
    case "after": {
      const date = dayOf(value)
      return date === null ? null : { kind: key, date }
    }
    default:
      return null
  }
}

/** Splits a search into free text, phrases and operators. */
export const parseSearch = (input: string): ParsedSearch => {
  const text: Array<string> = []
  const phrases: Array<string> = []
  const filters: Array<SearchFilter> = []
  const token = /(?:([a-z]+):(?:"([^"]*)"|(\S*)))|"([^"]*)"|(\S+)/gi
  for (const match of input.slice(0, 500).matchAll(token)) {
    const [whole, key, quoted, bare, phrase, plain] = match
    if (phrase !== undefined) {
      if (words(phrase).length > 0) phrases.push(phrase.slice(0, 200))
      continue
    }
    if (plain !== undefined) {
      text.push(plain)
      continue
    }
    const filter = filterOf(key!.toLowerCase(), (quoted ?? bare ?? "").toLowerCase())
    if (filter === null) text.push(whole)
    else filters.push(filter)
  }
  return { text: text.join(" "), phrases: phrases.slice(0, 5), filters: filters.slice(0, 20) }
}

const likeValue = (value: string) => `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`

export const searchMessages = async (
  db: ComponentQueries,
  input: {
    readonly userId: string
    readonly text: string
    readonly accountId: string | null
    readonly cursor: Cursor | null
    readonly limit: number
  },
): Promise<Array<MessageRow>> => {
  const parsed = parseSearch(input.text)
  const params: Array<unknown> = [input.userId, input.accountId]
  const param = (value: unknown) => {
    params.push(value)
    return `$${params.length}`
  }
  const conditions: Array<string> = []
  const prefix = prefixQuery(parsed.text)
  if (prefix !== null) conditions.push(`m.search @@ to_tsquery('simple', ${param(prefix)})`)
  for (const phrase of parsed.phrases) {
    conditions.push(`m.search @@ phraseto_tsquery('simple', ${param(phrase)})`)
  }
  for (const filter of parsed.filters) {
    switch (filter.kind) {
      case "from": {
        const like = param(likeValue(filter.value))
        conditions.push(
          `(lower(m.from_address) like ${like} escape '\\' or lower(m.from_name) like ${like} escape '\\')`,
        )
        break
      }
      case "to": {
        const like = param(likeValue(filter.value))
        conditions.push(`exists (select 1 from jsonb_array_elements(
            coalesce(m.recipients->'to', '[]') || coalesce(m.recipients->'cc', '[]')) r
          where lower(r->>'address') like ${like} escape '\\' or lower(r->>'name') like ${like} escape '\\')`)
        break
      }
      case "subject":
        conditions.push(`lower(m.subject) like ${param(likeValue(filter.value))} escape '\\'`)
        break
      case "has_attachment":
        conditions.push("m.has_attachments")
        break
      case "unread":
        conditions.push("not m.seen")
        break
      case "read":
        conditions.push("m.seen")
        break
      case "starred":
        conditions.push("m.flagged")
        break
      case "in":
        conditions.push(
          `exists (select 1 from folders f where f.id = m.view_folder_id and f.role = ${param(filter.role)})`,
        )
        break
      case "before":
        conditions.push(`m.received_at < ${param(filter.date)}`)
        break
      case "after":
        conditions.push(`m.received_at >= ${param(filter.date)}`)
        break
    }
  }
  if (conditions.length === 0) return []
  const after =
    input.cursor === null
      ? ""
      : `and (m.received_at, m.id) < (${param(input.cursor.at)}::timestamptz, ${param(input.cursor.id)}::uuid)`
  return db.query<MessageRow>(
    `select ${SUMMARY_COLUMNS} from messages m join accounts a on a.id = m.account_id
      where a.user_id = $1 and ($2::uuid is null or m.account_id = $2) and not m.hidden
        and ${conditions.join(" and ")} ${after}
      order by m.received_at desc, m.id desc limit ${param(input.limit)}`,
    params,
  ) as Promise<Array<MessageRow>>
}
