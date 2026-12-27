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
import { senderVerified, trustedSites } from "../mail/authentication.ts"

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

/**
 * Postgres refuses NUL in text and JSON strings and a lone surrogate in JSON; a sender can put
 * either anywhere. Cut first, so a cut through a surrogate pair is repaired too.
 */
const clean = (value: string, max = Number.POSITIVE_INFINITY): string =>
  (value.length > max ? value.slice(0, max) : value).replaceAll("\u0000", "").toWellFormed()

const addresses = (
  list: ReadonlyArray<{ name?: string | undefined; address?: string | undefined }> | undefined,
) =>
  (Array.isArray(list) ? list : []).slice(0, 200).map((entry) => ({
    name: clean(String(entry?.name ?? ""), 500),
    address: clean(String(entry?.address ?? ""), 500),
  }))

/** A date Postgres stores: years 1 to 9999, else null. */
const validDate = (value: unknown): Date | null => {
  if (!(value instanceof Date) && typeof value !== "string") return null
  const date = new Date(value)
  const year = date.getUTCFullYear()
  return Number.isNaN(date.getTime()) || year < 1 || year > 9999 ? null : date
}

/** A size for an `integer` column. */
const validSize = (value: unknown): number => {
  const size = Math.trunc(Number(value))
  return Number.isFinite(size) ? Math.min(Math.max(size, 0), 2_147_483_647) : 0
}

/** A mod-sequence for a `numeric(20)` column; anything else is not stored. */
const modseqText = (value: bigint | number | undefined): string | null => {
  const text = value?.toString() ?? null
  return text !== null && /^\d{1,20}$/.test(text) ? text : null
}

/**
 * Contacts for recipient suggestions: whom the person mailed (Sent), and who mailed them
 * (folders other than Sent, Drafts, Junk and Trash).
 */
const noteContacts = async (
  tx: ComponentQueries,
  account: Account,
  folder: Folder,
  at: Date,
  sender: { readonly name: string; readonly address: string },
  envelope: NonNullable<FetchMessageObject["envelope"]>,
) => {
  const people =
    folder.role === "sent"
      ? [
          ...addresses(envelope.to).slice(0, 50),
          ...addresses(envelope.cc).slice(0, 50),
          ...addresses(envelope.bcc).slice(0, 50),
        ]
      : folder.role === "drafts" || folder.role === "junk" || folder.role === "trash"
        ? []
        : [sender]
  const valid = people
    .map((person) => ({ name: person.name, address: person.address.trim().toLowerCase() }))
    .filter((person) => /^[^@\s]+@[^@\s]+$/.test(person.address) && person.address.length <= 320)
  if (valid.length === 0) return
  await tx.query(
    `insert into contacts (account_id, address, name, last_at)
     select $1, p.address, max(p.name), $4 from unnest($2::text[], $3::text[]) as p(address, name)
      group by p.address
     on conflict (account_id, address) do update
       set uses = contacts.uses + 1,
           name = case when excluded.last_at >= contacts.last_at and excluded.name <> ''
                       then excluded.name else contacts.name end,
           last_at = greatest(contacts.last_at, excluded.last_at)`,
    [account.id, valid.map((person) => person.address), valid.map((person) => person.name), at],
  )
}

/** Whether a flag change of the message `m` still waits to be sent to the server. */
const FLAGS_PENDING = `exists (select 1 from pending_actions p
  where p.kind = 'flags' and m.id = any(p.message_ids))`

const storeMessage = async (
  tx: ComponentQueries,
  account: Account,
  folder: Folder,
  meta: FetchMessageObject,
  body: ParsedBody | null,
): Promise<NewMessage | null> => {
  // Marked deleted by another client and not yet expunged: not shown.
  if (meta.flags?.has("\\Deleted") === true) {
    await tx.query(`delete from messages where folder_id = $1 and uid = $2`, [folder.id, meta.uid])
    return null
  }
  const flags = flagColumns(meta.flags)
  // A flag change still waiting for the server keeps the local flags until it is sent.
  const [existing] = await tx.query<{ id: string }>(
    `update messages m
        set seen = case when ${FLAGS_PENDING} then seen else $3 end,
            flagged = case when ${FLAGS_PENDING} then flagged else $4 end,
            answered = case when ${FLAGS_PENDING} then answered else $5 end,
            draft = $6, modseq = $7
      where folder_id = $1 and uid = $2 returning id`,
    [
      folder.id,
      meta.uid,
      flags.seen,
      flags.flagged,
      flags.answered,
      flags.draft,
      modseqText(meta.modseq),
    ],
  )
  if (existing !== undefined) return null
  const envelope = meta.envelope ?? {}
  const headers = clean(meta.headers?.toString("utf8") ?? "", 64 * 1024)
  const inReplyTo =
    messageIds(
      clean(String(envelope.inReplyTo ?? ""), 64 * 1024) || headerValue(headers, "in-reply-to"),
    )[0] ?? null
  const refs = messageIds(headerValue(headers, "references")).slice(-50)
  const messageId = messageIds(clean(String(envelope.messageId ?? ""), 64 * 1024))[0] ?? null
  if (messageId !== null) {
    // A message moved here on a server that does not report new UIDs: its row takes this UID.
    const [claimed] = await tx.query<{ id: string }>(
      `update messages set uid = $3, moved_at = null
        where id = (select id from messages
                     where folder_id = $1 and uid is null and message_id = $2 limit 1)
        returning id`,
      [folder.id, messageId, meta.uid],
    )
    if (claimed !== undefined) return null
  }
  const subject = clean(String(envelope.subject ?? ""), 998)
  const receivedAt = validDate(meta.internalDate) ?? validDate(envelope.date) ?? new Date()
  const [from] = addresses(envelope.from?.slice(0, 1))
  const sender = from ?? { name: "", address: "" }
  const threadId = await assignThread(tx, {
    accountId: account.id,
    messageId,
    references: [...(inReplyTo === null ? [] : [inReplyTo]), ...refs],
    baseSubject: baseSubject(subject),
    isReply: isReplySubject(subject),
    date: receivedAt,
  })
  const parts = attachmentParts(meta.bodyStructure)
  const text = body === null ? null : clean(body.text)
  const html = body?.html === null || body === null ? null : clean(body.html)
  const id = crypto.randomUUID()
  await tx.query(
    `insert into messages (id, account_id, folder_id, uid, modseq, message_id, in_reply_to, refs, thread_id,
                           subject, base_subject, from_name, from_address, recipients, sent_at, received_at, size,
                           seen, flagged, answered, draft, has_attachments, snippet, body_fetched, body_text, body_html,
                           sender_verified)
     values ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10, $11, $12, $13, $14::text::jsonb, $15, $16, $17, $18, $19, $20,
             $21, $22, $23, $24, $25, $26, $27)`,
    [
      id,
      account.id,
      folder.id,
      meta.uid,
      modseqText(meta.modseq),
      messageId,
      inReplyTo,
      refs,
      threadId,
      subject,
      clean(baseSubject(subject)),
      sender.name,
      sender.address,
      JSON.stringify({
        to: addresses(envelope.to),
        cc: addresses(envelope.cc),
        bcc: addresses(envelope.bcc),
        replyTo: addresses(envelope.replyTo),
      }),
      validDate(envelope.date),
      receivedAt,
      validSize(meta.size),
      flags.seen,
      flags.flagged,
      flags.answered,
      flags.draft,
      parts.some((part) => !part.inline),
      text === null ? "" : clean(snippetOf(text)),
      body !== null,
      text,
      html,
      senderVerified(headers, sender.address, trustedSites(account.email, account.imap.host)),
    ],
  )
  await noteContacts(tx, account, folder, receivedAt, sender, envelope)
  for (const part of parts) {
    await tx.query(
      `insert into attachments (id, message_id, part, filename, mime_type, size, content_id, inline)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        crypto.randomUUID(),
        id,
        clean(part.part, 200),
        clean(part.filename),
        part.mimeType,
        validSize(part.size),
        part.contentId === null ? null : clean(part.contentId),
        part.inline,
      ],
    )
  }
  if (flags.seen) return null
  return { id, threadId, fromName: sender.name, fromAddress: sender.address, subject }
}

const METADATA = {
  uid: true,
  flags: true,
  envelope: true,
  bodyStructure: true,
  size: true,
  internalDate: true,
  // Authentication-Results and Received in their order: whether the sender is verified.
  headers: ["references", "in-reply-to", "authentication-results", "received"],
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
  const limit = deps.limits.syncBodyBytes
  const small = metas.filter((meta) => validSize(meta.size) <= limit).map((meta) => meta.uid)
  const bodies = new Map<number, ParsedBody>()
  if (small.length > 0) {
    // The reported size is the server's word: never take more than the limit, and parse each
    // source as it arrives so only one is held at a time.
    for await (const message of client.fetch(
      small.join(","),
      { uid: true, source: { maxLength: limit + 1 } },
      { uid: true },
    )) {
      const source = message.source
      if (source === undefined || source.length > limit) continue
      try {
        bodies.set(message.uid, await parseBody(source, deps.limits.storedBodyChars))
      } catch (error) {
        deps.log.warn("Mail body could not be parsed", {
          accountId: account.id,
          uid: message.uid,
          error: String(error),
        })
      }
    }
  }
  try {
    return await deps.db.transaction(async (tx) => {
      const arrived: Array<NewMessage> = []
      for (const meta of metas) {
        const stored = await storeMessage(tx, account, folder, meta, bodies.get(meta.uid) ?? null)
        if (stored !== null) arrived.push(stored)
      }
      await progress(tx)
      return arrived
    })
  } catch (error) {
    // One message the database refuses must not stop the folder for good: store them one at a
    // time, a refused one without its body, and skip it only if even that fails.
    deps.log.warn("Storing a chunk of mail failed; storing one message at a time", {
      accountId: account.id,
      folderId: folder.id,
      error: String(error),
    })
    const arrived: Array<NewMessage> = []
    let stored = 0
    for (const meta of metas) {
      for (const body of [bodies.get(meta.uid) ?? null, null]) {
        try {
          const one = await deps.db.transaction((tx) =>
            storeMessage(tx, account, folder, meta, body),
          )
          if (one !== null) arrived.push(one)
          stored++
          break
        } catch (single) {
          if (body === null) {
            deps.log.warn("A message could not be stored; skipping it", {
              accountId: account.id,
              uid: meta.uid,
              error: String(single),
            })
          }
        }
      }
    }
    // Nothing could be stored. If the database answers, the mail is what it refuses: the folder
    // moves past it. If it does not, the database is the problem and the pass stops.
    if (stored === 0 && metas.length > 0) {
      await deps.db.query(`select 1`)
      deps.log.warn("No message of a chunk could be stored; moving past them", {
        accountId: account.id,
        folderId: folder.id,
        count: metas.length,
      })
    }
    await deps.db.transaction(progress)
    return arrived
  }
}

const chunks = <T>(items: ReadonlyArray<T>, size: number): Array<ReadonlyArray<T>> =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )

/** UIDs in `range`; a refused or malformed answer throws, never reads as "none". */
const uidsIn = async (client: ImapFlow, range: string): Promise<Array<number>> => {
  const found = await client.search({ uid: range }, { uid: true, strict: true })
  if (!Array.isArray(found)) throw new Error("The mail server did not answer a search")
  return found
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

/**
 * Stores the server's flags of `messages`; ones marked deleted are removed. Messages with a flag
 * change waiting for the server keep theirs, unless `force` (the server refused that change).
 */
export const applyFlags = async (
  deps: SyncDeps,
  folder: Folder,
  messages: ReadonlyArray<FetchMessageObject>,
  force = false,
): Promise<boolean> => {
  let changed = false
  await deps.db.transaction(async (tx) => {
    for (const message of messages) {
      if (message.flags?.has("\\Deleted") === true) {
        const removed = await tx.query(
          `delete from messages where folder_id = $1 and uid = $2 returning id`,
          [folder.id, message.uid],
        )
        if (removed.length > 0) changed = true
        continue
      }
      const flags = flagColumns(message.flags)
      const updated = await tx.query(
        `update messages m
            set seen = $3, flagged = $4, answered = $5, draft = $6, modseq = coalesce($7, modseq)
          where folder_id = $1 and uid = $2
            and (seen, flagged, answered, draft) is distinct from ($3, $4, $5, $6)
            and ($8 or not ${FLAGS_PENDING})
          returning id`,
        [
          folder.id,
          message.uid,
          flags.seen,
          flags.flagged,
          flags.answered,
          flags.draft,
          modseqText(message.modseq),
          force,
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
    // imapflow raises `box.highestModseq` as the server reports changes, also ones made after this
    // pass fetched its own: what is stored at the end is the value the pass fetched from, so a
    // change reported meanwhile is fetched by the next pass rather than skipped.
    const highestModseq = box.highestModseq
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
        // On a real change the stored UIDs name other messages now. On the first sync the only rows
        // are messages an action moved here, with UIDs the server just gave: they stay, and so do
        // moved rows waiting for their UID.
        if (start.uidvalidity !== null) {
          await tx.query(`delete from messages where folder_id = $1 and uid is not null`, [
            folder.id,
          ])
        }
        await tx.query(
          `update folders set uidvalidity = $2, top_uid = $3, low_uid = null, highest_modseq = $4,
                              initial_done = false, history_complete = false
            where id = $1`,
          [
            folder.id,
            box.uidValidity.toString(),
            Math.max(box.uidNext - 1, 0),
            modseqText(highestModseq),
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
        // Notifications are for new mail in the inbox only, after the first sync; a message an
        // action moved here is claimed above and is not new.
        if (folder.initialDone && folder.role === "inbox") arrived.push(...stored)
        changed = true
      }
      folder = await reloadFolder(deps.db, folder.id)
    }

    // Moved here without a reported UID and still not found: another client moved it on.
    await deps.db.query(
      `delete from messages where folder_id = $1 and uid is null and moved_at < now() - interval '10 minutes'`,
      [folder.id],
    )

    // 3 and 4. Flags and removals in the stored range.
    const low = folder.lowUid
    if (low !== null && folder.topUid >= low) {
      const range = `${low}:${folder.topUid}`
      if (box.exists > 0) {
        const condstore =
          client.enabled.has("CONDSTORE") &&
          folder.highestModseq !== null &&
          highestModseq !== undefined
        if (!condstore || highestModseq! > folder.highestModseq!) {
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
      modseqText(highestModseq),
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
    // One byte over the limit tells a message that is too large from one that fits exactly.
    const download = await client.download(String(message.uid), undefined, {
      uid: true,
      maxBytes: deps.limits.messageBytes + 1,
    })
    if (download.content === undefined) return null
    const parts: Array<Buffer> = []
    let total = 0
    for await (const chunk of download.content) {
      total += (chunk as Buffer).length
      if (total > deps.limits.messageBytes) {
        download.content.destroy()
        return null
      }
      parts.push(chunk as Buffer)
    }
    const parsed = await parseBody(Buffer.concat(parts), deps.limits.storedBodyChars)
    const body = {
      text: clean(parsed.text),
      html: parsed.html === null ? null : clean(parsed.html),
    }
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
