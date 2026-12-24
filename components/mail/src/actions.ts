/**
 * Message actions. They apply to the local copy first, so the page updates at once: a moved
 * message shows in its new folder (`shown_folder_id`), a deleted one is hidden. They are queued
 * by message id, and the account's connection sends them in order, looking up where each message
 * is on the server at that moment, so a later action on a message still being moved acts on it
 * where the earlier one left it.
 *
 * When the server refuses an action, the local change is undone and the server's state kept. When
 * the connection fails, the action stays queued for the next pass.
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
import { applyFlags, type SyncDeps } from "./sync/sync.ts"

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

type PendingKind = "flags" | "move" | "delete"

interface Target {
  readonly id: string
  readonly account_id: string
  readonly folder_id: string
  readonly view_folder_id: string
  readonly view_role: FolderRole | null
}

export interface ActionResult {
  /** Accounts with pending actions to send to the server. */
  readonly accountIds: ReadonlyArray<string>
  readonly folderIds: ReadonlyArray<string>
}

const queue = async (
  tx: ComponentQueries,
  accountId: string,
  messageIds: ReadonlyArray<string>,
  kind: PendingKind,
  data: unknown,
): Promise<void> => {
  if (messageIds.length === 0) return
  await tx.query(
    `insert into pending_actions (account_id, message_ids, kind, data)
     values ($1, $2::uuid[], $3, $4::jsonb)`,
    [accountId, messageIds, kind, JSON.stringify(data)],
  )
}

const groupBy = <T, K>(items: ReadonlyArray<T>, key: (item: T) => K): Map<K, Array<T>> => {
  const groups = new Map<K, Array<T>>()
  for (const item of items) {
    const list = groups.get(key(item))
    if (list === undefined) groups.set(key(item), [item])
    else list.push(item)
  }
  return groups
}

const destinationFor = async (
  tx: ComponentQueries,
  userId: string,
  accountId: string,
  action: MessageAction,
  targetFolderId: string | undefined,
): Promise<Folder | null> => {
  if (action === "move") {
    if (targetFolderId === undefined) {
      throw new HttpError(400, "invalid", "folderId is required to move")
    }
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
      `select m.id, m.account_id, m.folder_id, m.view_folder_id, f.role as view_role
         from messages m join folders f on f.id = m.view_folder_id
         join accounts a on a.id = m.account_id
        where m.id = any($1::uuid[]) and a.user_id = $2 and not m.hidden
        for update of m`,
      [unique, userId],
    )
    if (targets.length !== unique.length) throw notFound()
    const folderIds = new Set(targets.map((target) => target.view_folder_id))
    const flag = FLAG_CHANGES[action]
    for (const [accountId, ofAccount] of groupBy(targets, (target) => target.account_id)) {
      const ids = ofAccount.map((target) => target.id)
      if (flag !== undefined) {
        await tx.query(`update messages set ${flag.column} = $2 where id = any($1::uuid[])`, [
          ids,
          flag.value,
        ])
        await queue(
          tx,
          accountId,
          ids,
          "flags",
          flag.value ? { add: [flag.flag], remove: [] } : { add: [], remove: [flag.flag] },
        )
        continue
      }
      const destination = await destinationFor(tx, userId, accountId, action, targetFolderId)
      // Deleting from Trash (or without one) removes the messages for good.
      const removed =
        action === "delete"
          ? ofAccount.filter(
              (target) =>
                destination === null ||
                target.view_role === "trash" ||
                target.view_folder_id === destination.id,
            )
          : []
      if (removed.length > 0) {
        const removedIds = removed.map((target) => target.id)
        await tx.query(`update messages set hidden = true where id = any($1::uuid[])`, [removedIds])
        await queue(tx, accountId, removedIds, "delete", {})
      }
      if (destination === null) continue
      const moved = ofAccount.filter(
        (target) => !removed.includes(target) && target.view_folder_id !== destination.id,
      )
      if (moved.length === 0) continue
      const movedIds = moved.map((target) => target.id)
      await tx.query(
        `update messages
            set shown_folder_id = case when folder_id = $2 then null else $2::uuid end
          where id = any($1::uuid[])`,
        [movedIds, destination.id],
      )
      await queue(tx, accountId, movedIds, "move", { targetFolderId: destination.id })
      folderIds.add(destination.id)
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
    const [target] = await tx.query<{ account_id: string }>(
      `update messages set answered = true where id = $1 returning account_id`,
      [messageId],
    )
    if (target === undefined) return false
    await queue(tx, target.account_id, [messageId], "flags", { add: ["\\Answered"], remove: [] })
    return true
  })

interface PendingRow {
  id: string | number
  message_ids: ReadonlyArray<string>
  kind: PendingKind
  data: unknown
}

interface Located {
  readonly id: string
  readonly folder_id: string
  readonly uid: string | number | null
}

const parseData = <T>(data: unknown): T => (typeof data === "string" ? JSON.parse(data) : data) as T

/** The connection failed under a command: the action stays queued. */
export class ConnectionLost extends Error {}

/**
 * Moves messages without a plain EXPUNGE: MOVE where the server has it; otherwise COPY and
 * `\Deleted`, with UID EXPUNGE of exactly these messages only where UIDPLUS allows it, so
 * messages another client marked deleted are never expunged here.
 */
const moveUids = async (client: ImapFlow, range: string, target: string) => {
  if (client.capabilities.has("MOVE")) return client.messageMove(range, target, { uid: true })
  const copied = await client.messageCopy(range, target, { uid: true })
  if (copied === false) return false
  if (!(await client.messageFlagsAdd(range, ["\\Deleted"], { uid: true }))) return false
  if (client.capabilities.has("UIDPLUS") && !(await client.messageDelete(range, { uid: true }))) {
    return false
  }
  return copied
}

/**
 * Sends one action for messages in one folder (whose lock is held). True when the server took
 * it, false when it refused.
 */
const applyOnServer = async (
  deps: SyncDeps,
  client: ImapFlow,
  action: PendingRow,
  folder: Folder,
  target: Folder | undefined,
  group: ReadonlyArray<Located & { readonly uid: string | number }>,
): Promise<boolean> => {
  const range = group.map((row) => row.uid).join(",")
  const ids = group.map((row) => row.id)
  if (action.kind === "flags") {
    const { add, remove } = parseData<{ add: Array<string>; remove: Array<string> }>(action.data)
    if (add.length > 0 && !(await client.messageFlagsAdd(range, add, { uid: true }))) return false
    if (remove.length > 0 && !(await client.messageFlagsRemove(range, remove, { uid: true }))) {
      return false
    }
    return true
  }
  if (action.kind === "delete") {
    // Without UIDPLUS an expunge would remove every message marked deleted, not just these.
    const done = client.capabilities.has("UIDPLUS")
      ? await client.messageDelete(range, { uid: true })
      : await client.messageFlagsAdd(range, ["\\Deleted"], { uid: true })
    if (!done) return false
    await deps.db.query(`delete from messages where id = any($1::uuid[])`, [ids])
    return true
  }
  if (target === undefined) return false
  const result = await moveUids(client, range, target.path)
  if (result === false) return false
  await deps.db.transaction(async (tx) => {
    for (const row of group) {
      const newUid = result.uidMap?.get(Number(row.uid))
      if (newUid === undefined && client.capabilities.has("UIDPLUS")) {
        // The server reports new UIDs and has none for this one: it no longer had the message.
        await tx.query(`delete from messages where id = $1`, [row.id])
        continue
      }
      if (newUid === undefined) {
        // The new UID is unknown (no UIDPLUS): the row waits in the target until its sync finds
        // the message by Message-ID, so later actions on it still apply.
        await tx.query(
          `update messages
              set folder_id = $2, uid = null, moved_at = now(),
                  shown_folder_id = case when shown_folder_id = $2 then null else shown_folder_id end
            where id = $1`,
          [row.id, target.id],
        )
        continue
      }
      await tx.query(`delete from messages where folder_id = $1 and uid = $2 and id <> $3`, [
        target.id,
        newUid,
        row.id,
      ])
      await tx.query(
        `update messages
            set folder_id = $2, uid = $3,
                shown_folder_id = case when shown_folder_id = $2 then null else shown_folder_id end
          where id = $1`,
        [row.id, target.id, newUid],
      )
    }
  })
  return true
}

/** Undoes the local side of a refused action: the server's state stands. */
const revert = async (
  deps: SyncDeps,
  client: ImapFlow,
  action: PendingRow,
  folder: Folder,
  target: Folder | undefined,
  group: ReadonlyArray<Located & { readonly uid: string | number }>,
): Promise<void> => {
  const ids = group.map((row) => row.id)
  if (action.kind === "move") {
    await deps.db.query(
      `update messages set shown_folder_id = null
        where id = any($1::uuid[]) and shown_folder_id is not distinct from $2`,
      [ids, target?.id ?? null],
    )
  } else if (action.kind === "delete") {
    await deps.db.query(`update messages set hidden = false where id = any($1::uuid[])`, [ids])
  } else {
    const current = await client.fetchAll(
      group.map((row) => row.uid).join(","),
      { uid: true, flags: true },
      { uid: true },
    )
    await applyFlags(deps, folder, current, true)
  }
}

/**
 * Sends pending actions to the server in order and returns the folders they touched. A refused
 * action is dropped after its local side is undone; a lost connection throws and keeps it.
 */
export const flushActions = async (
  deps: SyncDeps,
  client: ImapFlow,
  account: Account,
): Promise<ReadonlyArray<string>> => {
  const touched = new Set<string>()
  const pending = await deps.db.query<PendingRow>(
    `select id, message_ids, kind, data from pending_actions where account_id = $1 order by id`,
    [account.id],
  )
  if (pending.length === 0) return []
  const folders = await foldersOf(deps.db, account.id)
  for (const action of pending) {
    const rows = await deps.db.query<Located>(
      `select id, folder_id, uid from messages where id = any($1::uuid[]) and account_id = $2`,
      [action.message_ids, account.id],
    )
    // A message whose new UID a sync has yet to find: this action and the later ones wait.
    if (rows.some((row) => row.uid === null)) {
      for (const row of rows) touched.add(row.folder_id)
      break
    }
    const target =
      action.kind === "move"
        ? folders.find(
            (entry) =>
              entry.id === parseData<{ targetFolderId: string }>(action.data).targetFolderId,
          )
        : undefined
    for (const [folderId, located] of groupBy(rows, (row) => row.folder_id)) {
      const folder = folders.find((entry) => entry.id === folderId)
      const group = located.filter(
        (row): row is Located & { uid: string | number } => row.uid !== null,
      )
      if (folder === undefined || group.length === 0) continue
      touched.add(folder.id)
      if (target !== undefined) touched.add(target.id)
      if (action.kind === "move" && target?.id === folder.id) {
        // Moved back where it is on the server: nothing to send.
        await deps.db.query(
          `update messages set shown_folder_id = null where id = any($1::uuid[])`,
          [group.map((row) => row.id)],
        )
        continue
      }
      const lock = await client.getMailboxLock(folder.path, { description: "action" })
      try {
        // After a UIDVALIDITY change the UIDs mean other messages; the sync refetches the folder.
        const uidValidity = (client.mailbox as MailboxObject).uidValidity
        if (folder.uidvalidity !== null && uidValidity !== folder.uidvalidity) continue
        let accepted: boolean
        try {
          accepted = await applyOnServer(deps, client, action, folder, target, group)
        } catch (error) {
          // A NO or BAD answer is a refusal like a `false` result; anything else is not.
          const status =
            typeof error === "object" && error !== null && "responseStatus" in error
              ? error.responseStatus
              : undefined
          if (!client.usable || (status !== "NO" && status !== "BAD")) throw error
          accepted = false
        }
        if (!client.usable) throw new ConnectionLost("The connection closed during an action")
        if (!accepted) {
          deps.log.warn("The mail server refused an action; keeping its state", {
            accountId: account.id,
            kind: action.kind,
          })
          await revert(deps, client, action, folder, target, group)
        }
      } catch (error) {
        if (!client.usable) throw new ConnectionLost("The connection closed during an action")
        throw error
      } finally {
        lock.release()
      }
    }
    await deps.db.query(`delete from pending_actions where id = $1`, [action.id])
  }
  return [...touched]
}
