/** Accounts: discovery, connecting (tested before saving), changing, removing, folders. */
import type { MailAuth } from "../accounts/auth.ts"
import { deleteAuth, loadAuth, storeAuth } from "../accounts/auth.ts"
import { ConnectError, testAccount } from "../accounts/connect.ts"
import { discover } from "../accounts/discovery.ts"
import { imapEndpoint, smtpEndpoint } from "../accounts/endpoints.ts"
import type { MailContext } from "../context.ts"
import { HttpError, json, readJson, router } from "../http/respond.ts"
import { ADDRESS, integer, Invalid, object, oneOf, optional, string } from "../http/validate.ts"
import {
  accountsOf,
  accountView,
  cleanSignature,
  insertAccount,
  ownedAccount,
} from "../store/accounts.ts"
import { folderViews, ownedFolder } from "../store/folders.ts"
import { syncOlder } from "../sync/sync.ts"

const password = string({ min: 1, max: 1000 })

const createBody = object({
  email: string({ min: 3, max: 254, pattern: ADDRESS }),
  password,
  displayName: optional(string({ max: 200, pattern: /^[^\r\n]*$/ })),
  username: optional(string({ min: 1, max: 254, pattern: /^[^\r\n]*$/ })),
  imap: optional(imapEndpoint),
  smtp: optional(smtpEndpoint),
  sentCopy: optional(oneOf("append", "provider")),
  signature: optional(string({ max: 4000 })),
  remoteImages: optional(oneOf("ask", "always")),
})

const updateBody = object({
  signature: optional(string({ max: 4000 })),
  remoteImages: optional(oneOf("ask", "always")),
  password: optional(password),
  displayName: optional(string({ max: 200, pattern: /^[^\r\n]*$/ })),
  username: optional(string({ min: 1, max: 254, pattern: /^[^\r\n]*$/ })),
  imap: optional(imapEndpoint),
  smtp: optional(smtpEndpoint),
  sentCopy: optional(oneOf("append", "provider")),
})

const olderBody = object({ count: optional(integer(1, 1000)) })

/** A failed connection test as an answer: which server, and what to fix. */
const refused = (error: unknown): never => {
  if (error instanceof ConnectError)
    throw new HttpError(422, `${error.service}_${error.code}`, error.message)
  throw error
}

export const accountRoutes = (ctx: MailContext): void => {
  const { host } = ctx
  const route = router(host)

  route("GET", "/discovery", async ({ query }) => {
    const email = query.get("email") ?? ""
    if (!ADDRESS.test(email) || email.length > 254)
      throw new Invalid("email", "must be a mail address")
    return json({ result: await discover(ctx.discovery, email) })
  })

  route("GET", "/accounts", async ({ user }) =>
    json({
      accounts: (await accountsOf(host.db, user.id)).map(accountView),
      limits: {
        attachmentBytes: ctx.limits.draftAttachmentBytes,
        recipients: ctx.limits.recipients,
        undoMs: ctx.timings.undoMs,
      },
    }),
  )

  const savePreferences = async (
    accountId: string,
    signature: string | undefined,
    remoteImages: "ask" | "always" | undefined,
    userId: string,
  ) => {
    await host.db.query(
      `update accounts set signature = coalesce($2, signature), remote_images = coalesce($3, remote_images)
        where id = $1`,
      [accountId, signature === undefined ? null : cleanSignature(signature), remoteImages ?? null],
    )
    return ownedAccount(host.db, userId, accountId)
  }

  route("POST", "/accounts", async ({ request, user, person }) => {
    const body = await readJson(request, createBody)
    const existing = await accountsOf(host.db, user.id)
    if (existing.length >= ctx.limits.accountsPerUser) {
      throw new HttpError(
        409,
        "too_many_accounts",
        `At most ${ctx.limits.accountsPerUser} accounts`,
      )
    }
    const email = body.email.toLowerCase()
    if (existing.some((account) => account.email === email)) {
      throw new HttpError(409, "exists", "This address is already connected")
    }
    const found =
      body.imap === undefined || body.smtp === undefined
        ? await discover(ctx.discovery, email)
        : null
    const imap = body.imap ?? found?.settings.imap
    const smtp = body.smtp ?? found?.settings.smtp
    if (imap === undefined || smtp === undefined) {
      throw new HttpError(
        422,
        "settings_required",
        "No settings are known for this address; enter the servers",
      )
    }
    // SRV answers are unauthenticated DNS: the password goes there only once the person has seen
    // the servers and sent them back (from GET /discovery).
    if (found?.source === "srv") {
      throw new HttpError(
        422,
        "confirm_settings",
        `Check the servers found for this address: IMAP ${imap.host}:${imap.port}, SMTP ${smtp.host}:${smtp.port}`,
      )
    }
    const auth: MailAuth = {
      kind: "password",
      username: body.username ?? email,
      password: body.password,
    }
    await testAccount(ctx.dialer, imap, smtp, auth).catch(refused)
    const inserted = await insertAccount(host.db, {
      id: crypto.randomUUID(),
      userId: user.id,
      email,
      displayName: body.displayName ?? user.name,
      username: auth.username,
      authKind: auth.kind,
      imap,
      smtp,
      sentCopy: body.sentCopy ?? found?.settings.sentCopy ?? "append",
    })
    const account =
      body.signature === undefined && body.remoteImages === undefined
        ? inserted
        : await savePreferences(inserted.id, body.signature, body.remoteImages, user.id)
    try {
      await storeAuth(host.secrets, account.id, auth)
    } catch (error) {
      await host.db.query(`delete from accounts where id = $1`, [account.id])
      throw error
    }
    await host.trail.record({
      action: "account.connect",
      as: person,
      details: { accountId: account.id },
    })
    await ctx.publish.accounts(user.id, account.id)
    ctx.sessions.of(account).start()
    return json({ account: accountView(account) }, 201)
  })

  route("PATCH", "/accounts/:accountId", async ({ request, user, person, params }) => {
    const account = await ownedAccount(host.db, user.id, params["accountId"])
    const body = await readJson(request, updateBody)
    const connectionChanged =
      body.password !== undefined ||
      body.username !== undefined ||
      body.imap !== undefined ||
      body.smtp !== undefined
    const imap = body.imap ?? account.imap
    const smtp = body.smtp ?? account.smtp
    // The stored password goes only to the servers it was saved for: a new host needs it again.
    const hostChanged =
      (body.imap !== undefined && body.imap.host !== account.imap.host) ||
      (body.smtp !== undefined && body.smtp.host !== account.smtp.host)
    if (hostChanged && body.password === undefined) {
      throw new HttpError(400, "password_required", "Enter the password to use other servers")
    }
    let auth: MailAuth | null = null
    if (connectionChanged) {
      const stored = body.password === undefined ? await loadAuth(host.secrets, account) : null
      auth = {
        kind: "password",
        username: body.username ?? account.username,
        password: body.password ?? stored!.password,
      }
      await testAccount(ctx.dialer, imap, smtp, auth).catch(refused)
    }
    await host.db.query(
      `update accounts set display_name = $2, username = $3, imap_host = $4, imap_port = $5, smtp_host = $6,
                           smtp_port = $7, sent_copy = $8, state = case when $9 then 'ok' else state end,
                           last_error = case when $9 then null else last_error end,
                           signature = $10, remote_images = $11
        where id = $1`,
      [
        account.id,
        body.displayName ?? account.displayName,
        auth?.username ?? account.username,
        imap.host,
        imap.port,
        smtp.host,
        smtp.port,
        body.sentCopy ?? account.sentCopy,
        connectionChanged,
        cleanSignature(body.signature ?? account.signature),
        body.remoteImages ?? account.remoteImages,
      ],
    )
    if (auth !== null && body.password !== undefined)
      await storeAuth(host.secrets, account.id, auth)
    const updated = await ownedAccount(host.db, user.id, account.id)
    if (connectionChanged) {
      await ctx.sessions.stop(account.id)
      ctx.sessions.of(updated).start()
    }
    await host.trail.record({
      action: "account.update",
      as: person,
      details: { accountId: account.id },
    })
    await ctx.publish.accounts(user.id, account.id)
    return json({ account: accountView(updated) })
  })

  route("DELETE", "/accounts/:accountId", async ({ user, person, params }) => {
    const account = await ownedAccount(host.db, user.id, params["accountId"])
    // Row and password first: a session started meanwhile finds no account and does not connect.
    await host.db.query(`delete from accounts where id = $1`, [account.id])
    await deleteAuth(host.secrets, account.id)
    await ctx.sessions.stop(account.id)
    await host.trail.record({
      action: "account.remove",
      as: person,
      details: { accountId: account.id },
    })
    await ctx.publish.accounts(user.id, account.id)
    return new Response(null, { status: 204 })
  })

  route("POST", "/accounts/:accountId/sync", async ({ user, params }) => {
    const account = await ownedAccount(host.db, user.id, params["accountId"])
    ctx.sessions.of(account).requestSyncAll()
    return json({ accepted: true }, 202)
  })

  route("GET", "/accounts/:accountId/folders", async ({ user, params }) => {
    const account = await ownedAccount(host.db, user.id, params["accountId"])
    return json({ folders: await folderViews(host.db, account.id) })
  })

  route("POST", "/folders/:folderId/older", async ({ request, user, params }) => {
    const folder = await ownedFolder(host.db, user.id, params["folderId"])
    const body = await readJson(request, olderBody)
    const account = await ownedAccount(host.db, user.id, folder.accountId)
    const loaded = await ctx.sessions
      .of(account)
      .run(
        (client) =>
          syncOlder(ctx.sync, client, account, folder, body.count ?? ctx.limits.olderBatch),
        { waitMs: ctx.timings.requestWaitMs },
      )
    if (loaded) await ctx.publish.folders(user.id, account.id, [folder.id])
    const [state] = await host.db.query<{ history_complete: boolean }>(
      `select history_complete from folders where id = $1`,
      [folder.id],
    )
    return json({ loaded, historyComplete: state?.history_complete ?? true })
  })
}
