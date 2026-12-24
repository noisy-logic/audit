/**
 * Message actions: applied to the local copy first, so the page updates at once, and queued as
 * pending actions that the account's connection applies to the server in order. When the server
 * refuses one, the local change is undone by fetching the messages again: the server wins.
 */
import type { ComponentDatabase, ComponentQueries } from "@audit/component-sdk/server"
import type { ImapFlow, MailboxObject } from "imapflow"
import { HttpError, notFound } from "./http/respond.ts"
import type { Account } from "./store/accounts.ts"
import {
  type Folder,
  folderById,
  folderByRole,
  foldersOf,
  type FolderRole,
} from "./store/folders.ts"
import { refetchMessages, type SyncDeps } from "./sync/sync.ts"

export const ACTIONS = [
  "read",
  "unread",
  "star",
  "unstar",
  "archive",
  "move",
  "delete",
  "spam",
  "not_spam",
] as const

export type MessageAction = (typeof ACTIONS)[number]

const FLAG_CHANGES: Partial<
  Record<MessageAction, { column: "seen" | "flagged"; flag: string; value: boolean }>
> = {
  read: { column: "seen", flag: "\\Seen", value: true },
  unread: { column: "seen", flag: "\\Seen", value: false },
  star: { column: "flagged", flag: "\\Flagged", value: true },
  unstar: { column: "flagged", flag: "\\Flagged", value: false },
}

const TARGET_ROLES: Partial<Record<MessageAction, ReadonlyArray<FolderRole>>> = {
  archive: ["archive", "all"],
  spam: ["junk"],
  not_spam: ["inbox"],
}

interface Target {
  readonly id: string
  readonly account_id: string
  readonly folder_id: string
  readonly uid: string | number | null
  readonly path: string
  readonly uidvalidity: string | number | null
  readonly role: FolderRole | null
}

export interface ActionResult {
  /** Accounts with pending actions to send to the server. */
  readonly accountIds: ReadonlyArray<string>
  readonly folderIds: ReadonlyArray<string>
}

const queue = (
  tx: ComponentQueries,
  accountId: string,
  folder: { readonly path: string; readonly uidvalidity: string | number | null },
  uids: ReadonlyArray<number>,
  kind: "flags" | "move" | "expunge",
  data: unknown,
) =>
  uids.length === 0 || folder.uidvalidity === null
    ? Promise.resolve()
    : tx
        .query(
          `insert into pending_actions (account_id, folder_path, uidvalidity, uids, kind, data)
           values ($1, $2, $3, $4::bigint[], $5, $6::jsonb)`,
          [accountId, folder.path, folder.uidvalidity, uids, kind, JSON.stringify(data)],
        )
        .then(() => {})

const groupBy = <T, K>(items: ReadonlyArray<T>, key: (item: T) => K): Map<K, Array<T>> => {
  const groups = new Map<K, Array<T>>()
  for (const item of items) {
    const list = groups.get(key(item))
    if (list === undefined) groups.set(key(item), [item])
    else list.push(item)
  }
  return groups
}

/**
 * Applies `action` to the person's messages locally and queues it for the server. Any id that is
 * not theirs makes the whole request a 404; nothing is applied.
 */
export const applyLocally = async (
  db: ComponentDatabase,
  userId: string,
  messageIds: ReadonlyArray<string>,
  action: MessageAction,
  targetFolderId: string | undefined,
): Promise<ActionResult> => {
  const unique = [...new Set(messageIds)]
  return db.transaction(async (tx) => {
    const targets = await tx.query<Target>(
      `select m.id, m.account_id, m.folder_id, m.uid, f.path, f.uidvalidity, f.role
         from messages m join folders f on f.id = m.folder_id join accounts a on a.id = m.account_id
        where m.id = any($1::uuid[]) and a.user_id = $2
        for update of m`,
      [unique, userId],
    )
    if (targets.length !== unique.length) throw notFound()
    const folderIds = new Set(targets.map((target) => target.folder_id))
    const flag = FLAG_CHANGES[action]
    for (const [accountId, ofAccount] of groupBy(targets, (target) => target.account_id)) {
      if (flag !== undefined) {
        await tx.query(`update messages set ${flag.column} = $2 where id = any($1::uuid[])`, [
          ofAccount.map((target) => target.id),
          flag.value,
        ])
        for (const inFolder of groupBy(ofAccount, (target) => target.folder_id).values()) {
          const first = inFolder[0]!
          await queue(
            tx,
            accountId,
            first,
            inFolder.flatMap((target) => (target.uid === null ? [] : [Number(target.uid)])),
            "flags",
            flag.value ? { add: [flag.flag], remove: [] } : { add: [], remove: [flag.flag] },
          )
        }
        continue
      }
      const destination = await destinationFor(tx, userId, accountId, action, targetFolderId)
      for (const inFolder of groupBy(ofAccount, (target) => target.folder_id).values()) {
        const source = inFolder[0]!
        const placed = inFolder.filter((target) => target.uid !== null)
        if (destination === null || source.folder_id === destination.id) {
          if (action !== "delete") continue
          // Deleting from Trash (or without one) removes the messages for good.
          await tx.query(`delete from messages where id = any($1::uuid[])`, [
            inFolder.map((target) => target.id),
          ])
          await queue(
            tx,
            accountId,
            source,
            placed.map((target) => Number(target.uid)),
            "expunge",
            {},
          )
          continue
        }
        await tx.query(
          `update messages set folder_id = $2, uid = null where id = any($1::uuid[])`,
          [inFolder.map((target) => target.id), destination.id],
        )
        await queue(
          tx,
          accountId,
          source,
          placed.map((target) => Number(target.uid)),
          "move",
          {
            target: destination.path,
            targetFolderId: destination.id,
            messages: placed.map((target) => [Number(target.uid), target.id]),
          },
        )
        folderIds.add(destination.id)
      }
    }
    return {
      accountIds: [...new Set(targets.map((target) => target.account_id))],
      folderIds: [...folderIds],
    }
  })
}

/** Marks a message answered after a reply went out; queued like any other flag change. */
export const markAnsweredLocally = (db: ComponentDatabase, messageId: string): Promise<boolean> =>
  db.transaction(async (tx) => {
    const [target] = await tx.query<Target>(
      `update messages m set answered = true from folders f
        where m.id = $1 and f.id = m.folder_id
        returning m.id, m.account_id, m.folder_id, m.uid, f.path, f.uidvalidity, f.role`,
      [messageId],
    )
    if (target === undefined) return false
    await queue(
      tx,
      target.account_id,
      target,
      target.uid === null ? [] : [Number(target.uid)],
      "flags",
      {
        add: ["\\Answered"],
        remove: [],
      },
    )
    return true
  })

const destinationFor = async (
  tx: ComponentQueries,
  userId: string,
  accountId: string,
  action: MessageAction,
  targetFolderId: string | undefined,
): Promise<Folder | null> => {
  if (action === "move") {
    if (targetFolderId === undefined)
      throw new HttpError(400, "invalid", "folderId is required to move")
    const [row] = await tx.query<{ id: string }>(
      `select f.id from folders f join accounts a on a.id = f.account_id
        where f.id = $1 and a.user_id = $2 and f.selectable`,
      [targetFolderId, userId],
    )
    const folder = row === undefined ? null : await folderById(tx, row.id)
    if (folder === null) throw notFound()
    if (folder.accountId !== accountId) {
      throw new HttpError(400, "invalid", "Messages can only move within their own account")
    }
    return folder
  }
  if (action === "delete") return folderByRole(tx, accountId, "trash")
  for (const role of TARGET_ROLES[action] ?? []) {
    const folder = await folderByRole(tx, accountId, role)
    if (folder !== null) return folder
  }
  throw new HttpError(
    409,
    "no_folder",
    `This account has no folder to ${action.replace("_", " ")} into`,
  )
}

interface PendingRow {
  id: string | number
  folder_path: string
  uidvalidity: string | number
  uids: ReadonlyArray<string | number>
  kind: "flags" | "move" | "expunge"
  data: unknown
}

/** Whether the server answered the command (NO or BAD) rather than the connection failing. */
const refusedByServer = (error: unknown): boolean => {
  const status = (error as { responseStatus?: unknown } | null)?.responseStatus
  return status === "NO" || status === "BAD"
}

const parseData = <T>(data: unknown): T => (typeof data === "string" ? JSON.parse(data) : data) as T

/**
 * Sends pending actions to the server in order. A refused action is dropped and its messages
 * fetched again; a connection failure leaves it queued and rethrows.
 */
export const flushActions = async (
  deps: SyncDeps,
  client: ImapFlow,
  account: Account,
): Promise<ReadonlyArray<string>> => {
  const touched = new Set<string>()
  const pending = await deps.db.query<PendingRow>(
    `select * from pending_actions where account_id = $1 order by id`,
    [account.id],
  )
  if (pending.length === 0) return []
  const folders = await foldersOf(deps.db, account.id)
  for (const action of pending) {
    const folder = folders.find((entry) => entry.path === action.folder_path)
    const uids = action.uids.map(Number)
    const restore: Array<{ folder: Folder; uids: Array<number> }> = []
    if (folder !== undefined) {
      const lock = await client.getMailboxLock(folder.path, { description: "action" })
      try {
        if ((client.mailbox as MailboxObject).uidValidity === BigInt(action.uidvalidity)) {
          await applyOnServer(deps, client, action, uids)
        }
      } catch (error) {
        if (!refusedByServer(error)) throw error
        deps.log.warn("The mail server refused an action; keeping its state", {
          accountId: account.id,
          kind: action.kind,
        })
        if (action.kind !== "flags") {
          const moved =
            action.kind === "move"
              ? parseData<{ messages: Array<[number, string]> }>(action.data)
              : null
          if (moved !== null) {
            await deps.db.query(`delete from messages where id = any($1::uuid[]) and uid is null`, [
              moved.messages.map(([, id]) => id),
            ])
          }
          restore.push({ folder, uids })
        }
      } finally {
        lock.release()
      }
      touched.add(folder.id)
      if (action.kind === "move") {
        touched.add(parseData<{ targetFolderId: string }>(action.data).targetFolderId)
      }
    }
    await deps.db.query(`delete from pending_actions where id = $1`, [action.id])
    for (const entry of restore)
      await refetchMessages(deps, client, account, entry.folder, entry.uids)
  }
  return [...touched]
}

const applyOnServer = async (
  deps: SyncDeps,
  client: ImapFlow,
  action: PendingRow,
  uids: ReadonlyArray<number>,
): Promise<void> => {
  const range = uids.join(",")
  if (action.kind === "flags") {
    const { add, remove } = parseData<{ add: Array<string>; remove: Array<string> }>(action.data)
    if (add.length > 0) await client.messageFlagsAdd(range, add, { uid: true })
    if (remove.length > 0) await client.messageFlagsRemove(range, remove, { uid: true })
    return
  }
  if (action.kind === "expunge") {
    await client.messageDelete(range, { uid: true })
    return
  }
  const { target, targetFolderId, messages } = parseData<{
    target: string
    targetFolderId: string
    messages: Array<[number, string]>
  }>(action.data)
  const result = await client.messageMove(range, target, { uid: true })
  if (result === false) throw Object.assign(new Error("Move failed"), { responseStatus: "NO" })
  for (const [uid, id] of messages) {
    const newUid = result.uidMap?.get(uid)
    if (newUid === undefined) {
      // Without UIDPLUS the new UID is unknown; the next sync of the target fetches the message.
      await deps.db.query(`delete from messages where id = $1 and uid is null`, [id])
      continue
    }
    await deps.db.transaction(async (tx) => {
      const [taken] = await tx.query(`select 1 from messages where folder_id = $1 and uid = $2`, [
        targetFolderId,
        newUid,
      ])
      if (taken === undefined) {
        await tx.query(`update messages set uid = $2 where id = $1 and folder_id = $3`, [
          id,
          newUid,
          targetFolderId,
        ])
      } else {
        await tx.query(`delete from messages where id = $1 and uid is null`, [id])
      }
    })
  }
}
