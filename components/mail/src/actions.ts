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
  /**
   * Messages deleted for good on a server that can only mark them deleted (no UIDPLUS): they
   * stay there, marked, until another mail app removes them.
   */
  readonly markedOnly: number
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
     values ($1, $2::uuid[], $3, $4::text::jsonb)`,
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
    let markedOnly = 0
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
          flag.value
            ? { add: [flag.flag], remove: [], action }
            : { add: [], remove: [flag.flag], action },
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
        await queue(tx, accountId, removedIds, "delete", { action })
        const [account] = await tx.query<{ expunges: boolean | null }>(
          `select expunges from accounts where id = $1`,
          [accountId],
        )
        if (account?.expunges === false) markedOnly += removedIds.length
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
      await queue(tx, accountId, movedIds, "move", { targetFolderId: destination.id, action })
      folderIds.add(destination.id)
    }
    return {
      accountIds: [...new Set(targets.map((target) => target.account_id))],
      folderIds: [...folderIds],
      markedOnly,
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

/** An action of the person's that the server refused; its local side was undone. */
export interface Refusal {
  readonly action: MessageAction
  readonly messageIds: ReadonlyArray<string>
  /** Folders whose contents changed back. */
  readonly folderIds: ReadonlyArray<string>
}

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
  readonly message_id: string | null
}

const parseData = <T>(data: unknown): T => (typeof data === "string" ? JSON.parse(data) : data) as T

/** The connection failed under a command: the action stays queued. */
export class ConnectionLost extends Error {}

/** A NO or BAD answer on a working connection: the server refused, the connection is fine. */
const isRefusal = (client: ImapFlow, error: unknown): boolean => {
  const status =
    typeof error === "object" && error !== null && "responseStatus" in error
      ? error.responseStatus
      : undefined
  return client.usable && (status === "NO" || status === "BAD")
}

/**
 * Moves messages without a plain EXPUNGE: MOVE where the server has it; otherwise COPY and
 * `\Deleted`, with UID EXPUNGE of exactly these messages only where UIDPLUS allows it, so
 * messages another client marked deleted are never expunged here. `copy` is the part of `range`
 * still to copy (an earlier attempt may have copied the rest).
 */
const moveUids = async (
  client: ImapFlow,
  range: string,
  copy: string,
  target: string,
): Promise<{ readonly uidMap?: Map<number, number> | undefined } | false> => {
  if (client.capabilities.has("MOVE")) return client.messageMove(range, target, { uid: true })
  const copied = copy === "" ? {} : await client.messageCopy(copy, target, { uid: true })
  if (copied === false) return false
  if (!(await client.messageFlagsAdd(range, ["\\Deleted"], { uid: true }))) return false
  if (client.capabilities.has("UIDPLUS") && !(await client.messageDelete(range, { uid: true }))) {
    return false
  }
  return copied
}

/**
 * Messages of `rows` the target already holds, by Message-ID: what an earlier COPY whose answer
 * was lost put there. Runs before the source folder is locked.
 */
const alreadyIn = async (
  client: ImapFlow,
  target: Folder,
  rows: ReadonlyArray<Located>,
): Promise<Set<string>> => {
  const found = new Set<string>()
  if (!rows.some((row) => row.message_id !== null)) return found
  let lock: Awaited<ReturnType<ImapFlow["getMailboxLock"]>>
  try {
    lock = await client.getMailboxLock(target.path, { description: "copy check" })
  } catch (error) {
    if (isRefusal(client, error)) return found
    throw error
  }
  try {
    for (const row of rows) {
      if (row.message_id === null) continue
      const uids = await client.search(
        { header: { "message-id": `<${row.message_id}>` } },
        { uid: true, strict: true },
      )
      if (Array.isArray(uids) && uids.length > 0) found.add(row.id)
    }
  } finally {
    lock.release()
  }
  return found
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
  copied: ReadonlySet<string>,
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
  if (!client.capabilities.has("MOVE")) {
    // A retry after this point first looks in the target for what the COPY already put there.
    await deps.db.query(
      `update pending_actions set data = data || '{"copyStarted": true}'::jsonb where id = $1`,
      [action.id],
    )
  }
  const copy = group
    .filter((row) => !copied.has(row.id))
    .map((row) => row.uid)
    .join(",")
  const result = await moveUids(client, range, copy, target.path)
  if (result === false) return false
  await deps.db.transaction(async (tx) => {
    for (const row of group) {
      const newUid = result.uidMap?.get(Number(row.uid))
      if (newUid === undefined && client.capabilities.has("UIDPLUS") && !copied.has(row.id)) {
        // The server reports new UIDs and has none for this one: it no longer had the message.
        await tx.query(`delete from messages where id = $1`, [row.id])
        continue
      }
      if (newUid === undefined) {
        // The new UID is unknown (no UIDPLUS, or copied by an earlier attempt): the row waits in the target until its sync finds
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
  client: ImapFlow | null,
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
  } else if (client !== null) {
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
  onRefused: (refusal: Refusal) => Promise<void> = async () => {},
): Promise<ReadonlyArray<string>> => {
  const touched = new Set<string>()
  // A refused action the person took (not one Mail queued itself) is reported after its undo.
  const refused = async (
    action: PendingRow,
    group: ReadonlyArray<Located>,
    folder: Folder,
    target: Folder | undefined,
  ) => {
    const taken = parseData<{ action?: MessageAction }>(action.data).action
    if (taken === undefined) return
    await onRefused({
      action: taken,
      messageIds: group.map((row) => row.id),
      folderIds: target === undefined ? [folder.id] : [folder.id, target.id],
    })
  }
  const pending = await deps.db.query<PendingRow>(
    `select id, message_ids, kind, data from pending_actions where account_id = $1 order by id`,
    [account.id],
  )
  if (pending.length === 0) return []
  const folders = await foldersOf(deps.db, account.id)
  for (const action of pending) {
    const rows = await deps.db.query<Located>(
      `select id, folder_id, uid, message_id from messages
        where id = any($1::uuid[]) and account_id = $2`,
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
      const copied =
        action.kind === "move" &&
        target !== undefined &&
        !client.capabilities.has("MOVE") &&
        parseData<{ copyStarted?: boolean }>(action.data).copyStarted === true
          ? await alreadyIn(client, target, group)
          : new Set<string>()
      let lock: Awaited<ReturnType<ImapFlow["getMailboxLock"]>>
      try {
        lock = await client.getMailboxLock(folder.path, { description: "action" })
      } catch (error) {
        if (!isRefusal(client, error)) {
          if (!client.usable) throw new ConnectionLost("The connection closed during an action")
          throw error
        }
        // The folder cannot be opened (deleted elsewhere, say): the action cannot apply. Its local
        // side is undone; the folder list sync removes the folder.
        deps.log.warn("A folder with pending actions could not be opened; dropping them", {
          accountId: account.id,
          kind: action.kind,
        })
        await revert(deps, null, action, folder, target, group)
        await refused(action, group, folder, target)
        continue
      }
      try {
        // After a UIDVALIDITY change the UIDs mean other messages; the sync refetches the folder.
        const uidValidity = (client.mailbox as MailboxObject).uidValidity
        if (folder.uidvalidity !== null && uidValidity !== folder.uidvalidity) continue
        let accepted: boolean
        try {
          accepted = await applyOnServer(deps, client, action, folder, target, group, copied)
        } catch (error) {
          // A NO or BAD answer is a refusal like a `false` result; anything else is not.
          if (!isRefusal(client, error)) throw error
          accepted = false
        }
        if (!client.usable) throw new ConnectionLost("The connection closed during an action")
        if (!accepted) {
          deps.log.warn("The mail server refused an action; keeping its state", {
            accountId: account.id,
            kind: action.kind,
          })
          await revert(deps, client, action, folder, target, group)
          await refused(action, group, folder, target)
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
