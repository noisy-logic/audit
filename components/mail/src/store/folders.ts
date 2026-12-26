/** Folder rows and their sync state. */
import type { ComponentQueries } from "@audit/component-sdk/server"
import { notFound } from "../http/respond.ts"
import { isUuid } from "../http/validate.ts"

export type FolderRole =
  | "inbox"
  | "sent"
  | "drafts"
  | "trash"
  | "junk"
  | "archive"
  | "all"
  | "flagged"

export interface Folder {
  readonly id: string
  readonly accountId: string
  readonly path: string
  readonly name: string
  readonly delimiter: string | null
  readonly role: FolderRole | null
  readonly selectable: boolean
  readonly uidvalidity: bigint | null
  readonly topUid: number
  readonly lowUid: number | null
  readonly highestModseq: bigint | null
  readonly initialDone: boolean
  readonly historyComplete: boolean
}

interface FolderRow {
  id: string
  account_id: string
  path: string
  name: string
  delimiter: string | null
  role: FolderRole | null
  selectable: boolean
  uidvalidity: string | number | null
  top_uid: string | number
  low_uid: string | number | null
  highest_modseq: string | number | null
  initial_done: boolean
  history_complete: boolean
}

export const toFolder = (row: FolderRow): Folder => ({
  id: row.id,
  accountId: row.account_id,
  path: row.path,
  name: row.name,
  delimiter: row.delimiter,
  role: row.role,
  selectable: row.selectable,
  uidvalidity: row.uidvalidity === null ? null : BigInt(row.uidvalidity),
  topUid: Number(row.top_uid),
  lowUid: row.low_uid === null ? null : Number(row.low_uid),
  highestModseq: row.highest_modseq === null ? null : BigInt(row.highest_modseq),
  initialDone: row.initial_done,
  historyComplete: row.history_complete,
})

export const foldersOf = async (db: ComponentQueries, accountId: string): Promise<Array<Folder>> =>
  (
    await db.query<FolderRow>(`select * from folders where account_id = $1 order by path`, [
      accountId,
    ])
  ).map(toFolder)

export const folderById = async (db: ComponentQueries, id: string): Promise<Folder | null> => {
  const [row] = await db.query<FolderRow>(`select * from folders where id = $1`, [id])
  return row === undefined ? null : toFolder(row)
}

export const folderByRole = async (
  db: ComponentQueries,
  accountId: string,
  role: FolderRole,
): Promise<Folder | null> => {
  const [row] = await db.query<FolderRow>(
    `select * from folders where account_id = $1 and role = $2 and selectable order by path limit 1`,
    [accountId, role],
  )
  return row === undefined ? null : toFolder(row)
}

/** The person's folder, or 404. */
export const ownedFolder = async (
  db: ComponentQueries,
  userId: string,
  id: string | undefined,
): Promise<Folder> => {
  if (!isUuid(id)) throw notFound()
  const [row] = await db.query<FolderRow>(
    `select f.* from folders f join accounts a on a.id = f.account_id where f.id = $1 and a.user_id = $2`,
    [id, userId],
  )
  if (row === undefined) throw notFound()
  return toFolder(row)
}

export interface FolderView {
  readonly id: string
  readonly accountId: string
  readonly path: string
  readonly name: string
  readonly role: FolderRole | null
  readonly selectable: boolean
  readonly total: number
  readonly unread: number
  readonly historyComplete: boolean
}

export const folderViews = async (
  db: ComponentQueries,
  accountId: string,
): Promise<Array<FolderView>> => {
  const rows = await db.query<FolderRow & { total: string | number; unread: string | number }>(
    `select f.*,
            (select count(*) from messages m where m.view_folder_id = f.id and not m.hidden) as total,
            (select count(*) from messages m where m.view_folder_id = f.id and not m.hidden and not m.seen) as unread
       from folders f where f.account_id = $1 order by (f.role = 'inbox') desc nulls last, f.path`,
    [accountId],
  )
  return rows.map((row) => ({
    id: row.id,
    accountId: row.account_id,
    path: row.path,
    name: row.name,
    role: row.role,
    selectable: row.selectable,
    total: Number(row.total),
    unread: Number(row.unread),
    historyComplete: row.history_complete,
  }))
}
