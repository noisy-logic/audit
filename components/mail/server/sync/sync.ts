/**
 * Folder sync over one IMAP connection.
 *
 * Each folder keeps `uidvalidity`, `top_uid` (highest UID stored; new mail is above it), `low_uid`
 * (lowest UID fetched; older mail loads on demand) and `highest_modseq`. A pass:
 * 1. resets the folder when UIDVALIDITY changed,
 * 2. fetches new messages above `top_uid`, oldest first,
 * 3. fetches flag changes in `[low_uid, top_uid]`, by CHANGEDSINCE when the server has CONDSTORE
 *    and by comparing every flag otherwise,
 * 4. deletes local messages the server no longer has in that range (moved or expunged),
 * 5. continues the first sync, newest first, until `initialMessages` are stored.
 * Messages and the folder's progress commit together per chunk, so a crash resumes where it
 * stopped. Bodies of small messages are fetched with them; larger ones when opened.
 */
import type {
  ComponentDatabase,
  ComponentLogger,
  ComponentQueries,
} from "@audit/component-sdk/server"
import type { FetchMessageObject, ImapFlow, MailboxObject } from "imapflow"
import type { MailLimits } from "../options.ts"
import type { Account } from "../store/accounts.ts"
import { type Folder, type FolderRole, folderById, foldersOf } from "../store/folders.ts"
import {
  attachmentParts,
  baseSubject,
  headerValue,
  htmlText,
  isReplySubject,
  messageIds,
  type ParsedBody,
  parseBody,
  snippetOf,
} from "../mail/parse.ts"
import { assignThread } from "../mail/threads.ts"

export interface SyncDeps {
  readonly db: ComponentDatabase
  readonly limits: MailLimits
  readonly log: ComponentLogger
}

export interface NewMessage {
  readonly id: string
  readonly threadId: string
  readonly fromName: string
  readonly fromAddress: string
  readonly subject: string
}

export interface FolderSyncResult {
  readonly changed: boolean
  /** Unread messages that arrived in the inbox since the last pass, after the first sync. */
  readonly arrived: ReadonlyArray<NewMessage>
}

const ROLES: Record<string, FolderRole> = {
  "\\Inbox": "inbox",
  "\\Sent": "sent",
  "\\Drafts": "drafts",
  "\\Trash": "trash",
  "\\Junk": "junk",
  "\\Archive": "archive",
  "\\All": "all",
  "\\Flagged": "flagged",
}

/** Mirrors the server's folder list; folders gone from the server are deleted with their mail. */
export const syncFolderList = async (
  deps: SyncDeps,
  client: ImapFlow,
  account: Account,
): Promise<Array<Folder>> => {
  const listed = await client.list()
  await deps.db.transaction(async (tx) => {
    for (const entry of listed) {
      const selectable = !entry.flags.has("\\Noselect") && !entry.flags.has("\\NonExistent")
      const role =
        entry.path.toUpperCase() === "INBOX" ? "inbox" : (ROLES[entry.specialUse ?? ""] ?? null)
      await tx.query(
        `insert into folders (id, account_id, path, name, delimiter, role, selectable)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (account_id, path) do update
           set name = excluded.name, delimiter = excluded.delimiter, role = excluded.role,
               selectable = excluded.selectable`,
        [
          crypto.randomUUID(),
          account.id,
          entry.path,
          entry.name,
          entry.delimiter ?? null,
          role,
          selectable,
        ],
      )
    }
    await tx.query(`delete from folders where account_id = $1 and not (path = any($2::text[]))`, [
      account.id,
      listed.map((entry) => entry.path),
    ])
  })
  return foldersOf(deps.db, account.id)
}

const flagColumns = (flags: Set<string> | undefined) => ({
  seen: flags?.has("\\Seen") ?? false,
  flagged: flags?.has("\\Flagged") ?? false,
  answered: flags?.has("\\Answered") ?? false,
  draft: flags?.has("\\Draft") ?? false,
})

const addresses = (
  list: ReadonlyArray<{ name?: string | undefined; address?: string | undefined }> | undefined,
) =>
  (list ?? [])
    .slice(0, 200)
    .map((entry) => ({ name: entry.name ?? "", address: entry.address ?? "" }))

const validDate = (value: Date | string | undefined): Date | null => {
  if (value === undefined) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

const storeMessage = async (
  tx: ComponentQueries,
  account: Account,
  folder: Folder,
  meta: FetchMessageObject,
  body: ParsedBody | null,
): Promise<NewMessage | null> => {
  const flags = flagColumns(meta.flags)
  const [existing] = await tx.query<{ id: string }>(
    `update messages set seen = $3, flagged = $4, answered = $5, draft = $6, modseq = $7
      where folder_id = $1 and uid = $2 returning id`,
    [
      folder.id,
      meta.uid,
      flags.seen,
      flags.flagged,
      flags.answered,
      flags.draft,
      meta.modseq?.toString() ?? null,
    ],
  )
  if (existing !== undefined) return null
  const envelope = meta.envelope ?? {}
  const headers = meta.headers?.toString("utf8") ?? ""
  const inReplyTo = messageIds(envelope.inReplyTo ?? headerValue(headers, "in-reply-to"))[0] ?? null
  const refs = messageIds(headerValue(headers, "references")).slice(-50)
  const messageId = messageIds(envelope.messageId)[0] ?? null
  const subject = (envelope.subject ?? "").slice(0, 998)
  const receivedAt = validDate(meta.internalDate) ?? validDate(envelope.date) ?? new Date()
  const from = envelope.from?.[0]
  const threadId = await assignThread(tx, {
    accountId: account.id,
    messageId,
    references: [...(inReplyTo === null ? [] : [inReplyTo]), ...refs],
    baseSubject: baseSubject(subject),
    isReply: isReplySubject(subject),
    date: receivedAt,
  })
  const parts = attachmentParts(meta.bodyStructure)
  const text = body === null ? null : body.text
  const id = crypto.randomUUID()
  await tx.query(
    `insert into messages (id, account_id, folder_id, uid, modseq, message_id, in_reply_to, refs, thread_id,
                           subject, base_subject, from_name, from_address, recipients, sent_at, received_at, size,
                           seen, flagged, answered, draft, has_attachments, snippet, body_fetched, body_text, body_html)
     values ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10, $11, $12, $13, $14::jsonb, $15, $16, $17, $18, $19, $20,
             $21, $22, $23, $24, $25, $26)`,
    [
      id,
      account.id,
      folder.id,
      meta.uid,
      meta.modseq?.toString() ?? null,
      messageId,
      inReplyTo,
      refs,
      threadId,
      subject,
      baseSubject(subject),
      (from?.name ?? "").slice(0, 500),
      (from?.address ?? "").slice(0, 500),
      JSON.stringify({
        to: addresses(envelope.to),
        cc: addresses(envelope.cc),
        bcc: addresses(envelope.bcc),
        replyTo: addresses(envelope.replyTo),
      }),
      validDate(envelope.date),
      receivedAt,
      meta.size ?? 0,
      flags.seen,
      flags.flagged,
      flags.answered,
      flags.draft,
      parts.some((part) => !part.inline),
      text === null ? "" : snippetOf(text),
      body !== null,
      text,
      body?.html ?? null,
    ],
  )
  for (const part of parts) {
    await tx.query(
      `insert into attachments (id, message_id, part, filename, mime_type, size, content_id, inline)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        crypto.randomUUID(),
        id,
        part.part,
        part.filename,
        part.mimeType,
        part.size,
        part.contentId,
        part.inline,
      ],
    )
  }
  if (flags.seen) return null
  return { id, threadId, fromName: from?.name ?? "", fromAddress: from?.address ?? "", subject }
}

const METADATA = {
  uid: true,
  flags: true,
  envelope: true,
  bodyStructure: true,
  size: true,
  internalDate: true,
  headers: ["references", "in-reply-to"],
} as const

/** Fetches and stores `uids`; `progress` updates the folder's state in the same transaction. */
const fetchChunk = async (
  deps: SyncDeps,
  client: ImapFlow,
  account: Account,
  folder: Folder,
  uids: ReadonlyArray<number>,
  progress: (tx: ComponentQueries) => Promise<void>,
): Promise<Array<NewMessage>> => {
  const metas = await client.fetchAll(
    uids.join(","),
    { ...METADATA, headers: [...METADATA.headers] },
    { uid: true },
  )
  const small = metas
    .filter((meta) => (meta.size ?? 0) <= deps.limits.syncBodyBytes)
    .map((meta) => meta.uid)
  const sources = new Map<number, Buffer>()
  if (small.length > 0) {
    for await (const message of client.fetch(
      small.join(","),
      { uid: true, source: true },
      { uid: true },
    )) {
      if (message.source !== undefined) sources.set(message.uid, message.source)
    }
  }
  const bodies = new Map<number, ParsedBody>()
  for (const [uid, source] of sources) {
    try {
      bodies.set(uid, await parseBody(source, deps.limits.storedBodyChars))
    } catch (error) {
      deps.log.warn("Mail body could not be parsed", {
        accountId: account.id,
        uid,
        error: String(error),
      })
    }
  }
  return deps.db.transaction(async (tx) => {
    const arrived: Array<NewMessage> = []
    for (const meta of metas) {
      const stored = await storeMessage(tx, account, folder, meta, bodies.get(meta.uid) ?? null)
      if (stored !== null) arrived.push(stored)
    }
    await progress(tx)
    return arrived
  })
}

const chunks = <T>(items: ReadonlyArray<T>, size: number): Array<ReadonlyArray<T>> =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )

const uidsIn = async (client: ImapFlow, range: string): Promise<Array<number>> => {
  const found = await client.search({ uid: range }, { uid: true })
  return Array.isArray(found) ? found : []
}

const reloadFolder = async (db: ComponentQueries, id: string): Promise<Folder> => {
  const folder = await folderById(db, id)
  if (folder === null) throw new Error("Folder disappeared during sync")
  return folder
}

/**
 * Fetches up to `count` messages below `low_uid`, newest first, committing the new `low_uid` with
 * each chunk. Marks the folder's history complete when nothing older is left.
 */
const fetchOlder = async (
  deps: SyncDeps,
  client: ImapFlow,
  account: Account,
  folder: Folder,
  count: number,
): Promise<boolean> => {
  const low = folder.lowUid ?? folder.topUid + 1
  const below =
    low > 1 && count > 0 ? (await uidsIn(client, `1:${low - 1}`)).filter((uid) => uid < low) : []
  const wanted = below.toSorted((a, b) => b - a).slice(0, count)
  for (const chunk of chunks(wanted, deps.limits.syncChunk)) {
    const lowest = Math.min(...chunk)
    await fetchChunk(deps, client, account, folder, chunk, (tx) =>
      tx.query(`update folders set low_uid = $2 where id = $1`, [folder.id, lowest]).then(() => {}),
    )
  }
  const complete = wanted.length === below.length
  if (complete)
    await deps.db.query(`update folders set history_complete = true where id = $1`, [folder.id])
  return wanted.length > 0
}

const applyFlags = async (
  deps: SyncDeps,
  folder: Folder,
  messages: ReadonlyArray<FetchMessageObject>,
): Promise<boolean> => {
  let changed = false
  await deps.db.transaction(async (tx) => {
    for (const message of messages) {
      const flags = flagColumns(message.flags)
      const updated = await tx.query(
        `update messages set seen = $3, flagged = $4, answered = $5, draft = $6, modseq = coalesce($7, modseq)
          where folder_id = $1 and uid = $2
            and (seen, flagged, answered, draft) is distinct from ($3, $4, $5, $6)
          returning id`,
        [
          folder.id,
          message.uid,
          flags.seen,
          flags.flagged,
          flags.answered,
          flags.draft,
          message.modseq?.toString() ?? null,
        ],
      )
      if (updated.length > 0) changed = true
    }
  })
  return changed
}

/** One sync pass over a folder; see the module comment. */
export const syncFolder = async (
  deps: SyncDeps,
  client: ImapFlow,
  account: Account,
  start: Folder,
): Promise<FolderSyncResult> => {
  const lock = await client.getMailboxLock(start.path, { description: "sync" })
  try {
    const box = client.mailbox as MailboxObject
    let folder = start
    let changed = false
    if (folder.uidvalidity !== box.uidValidity) {
      if (folder.uidvalidity !== null) {
        deps.log.info("Mail folder UIDVALIDITY changed; refetching it", {
          accountId: account.id,
          folderId: folder.id,
        })
      }
      await deps.db.transaction(async (tx) => {
        await tx.query(`delete from messages where folder_id = $1`, [folder.id])
        await tx.query(`delete from pending_actions where account_id = $1 and folder_path = $2`, [
          account.id,
          folder.path,
        ])
        await tx.query(
          `update folders set uidvalidity = $2, top_uid = $3, low_uid = null, highest_modseq = $4,
                              initial_done = false, history_complete = false
            where id = $1`,
          [
            folder.id,
            box.uidValidity.toString(),
            Math.max(box.uidNext - 1, 0),
            box.highestModseq?.toString() ?? null,
          ],
        )
      })
      folder = await reloadFolder(deps.db, folder.id)
      changed = start.uidvalidity !== null
    }

    // 2. New messages.
    const arrived: Array<NewMessage> = []
    if (box.exists > 0) {
      const above = (await uidsIn(client, `${folder.topUid + 1}:*`)).filter(
        (uid) => uid > folder.topUid,
      )
      for (const chunk of chunks(
        above.toSorted((a, b) => a - b),
        deps.limits.syncChunk,
      )) {
        const highest = Math.max(...chunk)
        const stored = await fetchChunk(deps, client, account, folder, chunk, (tx) =>
          tx
            .query(
              `update folders set top_uid = $2, low_uid = coalesce(low_uid, $3) where id = $1`,
              [folder.id, highest, Math.min(...chunk)],
            )
            .then(() => {}),
        )
        if (folder.initialDone) arrived.push(...stored)
        changed = true
      }
      folder = await reloadFolder(deps.db, folder.id)
    }

    // 3 and 4. Flags and removals in the stored range.
    const low = folder.lowUid
    if (low !== null && folder.topUid >= low) {
      const range = `${low}:${folder.topUid}`
      if (box.exists > 0) {
        const condstore =
          client.enabled.has("CONDSTORE") &&
          folder.highestModseq !== null &&
          box.highestModseq !== undefined
        if (!condstore || box.highestModseq! > folder.highestModseq!) {
          const updates = await client.fetchAll(
            range,
            { uid: true, flags: true },
            condstore ? { uid: true, changedSince: folder.highestModseq! } : { uid: true },
          )
          if (await applyFlags(deps, folder, updates)) changed = true
        }
      }
      const present = new Set(box.exists > 0 ? await uidsIn(client, range) : [])
      const local = await deps.db.query<{ id: string; uid: string | number }>(
        `select id, uid from messages where folder_id = $1 and uid between $2 and $3`,
        [folder.id, low, folder.topUid],
      )
      const gone = local.filter((row) => !present.has(Number(row.uid))).map((row) => row.id)
      if (gone.length > 0) {
        await deps.db.query(`delete from messages where id = any($1::uuid[])`, [gone])
        changed = true
      }
    }

    // 5. The first sync, newest first.
    if (!folder.initialDone) {
      const [{ count } = { count: 0 }] = await deps.db.query<{ count: string | number }>(
        `select count(*) as count from messages where folder_id = $1`,
        [folder.id],
      )
      if (
        await fetchOlder(deps, client, account, folder, deps.limits.initialMessages - Number(count))
      )
        changed = true
      await deps.db.query(`update folders set initial_done = true where id = $1`, [folder.id])
    }

    await deps.db.query(`update folders set highest_modseq = $2 where id = $1`, [
      folder.id,
      box.highestModseq?.toString() ?? null,
    ])
    return { changed, arrived }
  } finally {
    lock.release()
  }
}

/** Fetches the next `count` older messages of a folder. */
export const syncOlder = async (
  deps: SyncDeps,
  client: ImapFlow,
  account: Account,
  folder: Folder,
  count: number,
): Promise<boolean> => {
  const lock = await client.getMailboxLock(folder.path, { description: "older" })
  try {
    const box = client.mailbox as MailboxObject
    if (folder.uidvalidity !== box.uidValidity) return false
    return await fetchOlder(deps, client, account, folder, count)
  } finally {
    lock.release()
  }
}

/**
 * Fetches `uids` of a folder again, for messages a local action took away that the server kept
 * (an action it refused): the server's state wins.
 */
export const refetchMessages = async (
  deps: SyncDeps,
  client: ImapFlow,
  account: Account,
  folder: Folder,
  uids: ReadonlyArray<number>,
): Promise<void> => {
  if (uids.length === 0) return
  const lock = await client.getMailboxLock(folder.path, { description: "refetch" })
  try {
    if ((client.mailbox as MailboxObject).uidValidity !== folder.uidvalidity) return
    const present = await uidsIn(client, uids.join(","))
    for (const chunk of chunks(present, deps.limits.syncChunk)) {
      await fetchChunk(deps, client, account, folder, chunk, async () => {})
    }
  } finally {
    lock.release()
  }
}

/** Fetches and stores the body of a message too large to fetch while syncing. */
export const fetchBody = async (
  deps: SyncDeps,
  client: ImapFlow,
  folder: Folder,
  message: { readonly id: string; readonly uid: number },
): Promise<ParsedBody | null> => {
  const lock = await client.getMailboxLock(folder.path, { description: "body" })
  try {
    if ((client.mailbox as MailboxObject).uidValidity !== folder.uidvalidity) return null
    const download = await client.download(String(message.uid), undefined, {
      uid: true,
      maxBytes: deps.limits.messageBytes,
    })
    if (download.content === undefined) return null
    const parts: Array<Buffer> = []
    for await (const chunk of download.content) parts.push(chunk as Buffer)
    const body = await parseBody(Buffer.concat(parts), deps.limits.storedBodyChars)
    await deps.db.query(
      `update messages set body_fetched = true, body_text = $2, body_html = $3,
              snippet = case when snippet = '' then $4 else snippet end
        where id = $1`,
      [
        message.id,
        body.text,
        body.html,
        snippetOf(body.text === "" && body.html !== null ? htmlText(body.html) : body.text),
      ],
    )
    return body
  } finally {
    lock.release()
  }
}
