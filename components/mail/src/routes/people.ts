/** People: recipient suggestions, and senders whose images load for the person. */
import type { MailContext } from "../context.ts"
import { HttpError, json, limitParam, router } from "../http/respond.ts"
import { ownedMessage } from "../store/messages.ts"

export const peopleRoutes = (ctx: MailContext): void => {
  const { host } = ctx
  const route = router(host)

  // Most used first; `q` matches the start of the address or any part of the name.
  route("GET", "/contacts", async ({ user, query }) => {
    const q = (query.get("q") ?? "").trim().toLowerCase().slice(0, 100)
    const limit = limitParam(query, 10, 50)
    const like = q.replace(/[\\%_]/g, (char) => `\\${char}`)
    const rows = await host.db.query<{ address: string; name: string | null }>(
      `select c.address, (array_agg(c.name order by c.last_at desc) filter (where c.name <> ''))[1] as name
         from contacts c join accounts a on a.id = c.account_id
        where a.user_id = $1
          and ($2 = '' or c.address like $2 || '%' escape '\\' or lower(c.name) like '%' || $2 || '%' escape '\\')
        group by c.address
        order by sum(c.uses) desc, max(c.last_at) desc, c.address
        limit $3`,
      [user.id, like, limit],
    )
    const contacts: Array<{ name: string; address: string; source: "mail" | "member" }> = rows.map(
      (row) => ({ name: row.name ?? "", address: row.address, source: "mail" }),
    )
    // Members, with an address only where the app shows it to this person, or where the person's
    // own mail already holds it: Mail never reveals an address the app hides.
    const listed = new Set(contacts.map((contact) => contact.address))
    const members = await host.people.search(user.id, q, limit)
    const hidden = new Map<string, string>()
    for (const member of members) {
      if (member.email !== null) continue
      const known = (await host.people.get(member.id))?.email.toLowerCase()
      if (known !== undefined) hidden.set(member.id, known)
    }
    const knownHidden = new Set(
      hidden.size === 0
        ? []
        : (
            await host.db.query<{ address: string }>(
              `select distinct c.address from contacts c join accounts a on a.id = c.account_id
                where a.user_id = $1 and c.address = any($2::text[])`,
              [user.id, [...hidden.values()]],
            )
          ).map((row) => row.address),
    )
    for (const member of members) {
      const address =
        member.email?.toLowerCase() ??
        (knownHidden.has(hidden.get(member.id) ?? "") ? hidden.get(member.id)! : null)
      if (member.id === user.id || address === null || listed.has(address)) continue
      if (contacts.length >= limit) break
      listed.add(address)
      contacts.push({ name: member.name, address, source: "member" })
    }
    return json({ contacts })
  })

  // "Always show images from this sender", from a message whose sender the server verified: a
  // From address alone can be forged.
  route("POST", "/messages/:messageId/sender-images", async ({ user, params }) => {
    const message = await ownedMessage(host.db, user.id, params["messageId"])
    if (message.sender_verified !== true) {
      throw new HttpError(
        409,
        "not_verified",
        "The mail server did not verify this sender; images can be loaded for this message only",
      )
    }
    await host.db.query(
      `insert into sender_images (user_id, address) values ($1, $2) on conflict do nothing`,
      [user.id, message.from_address.toLowerCase()],
    )
    return new Response(null, { status: 204 })
  })

  route("GET", "/senders/images", async ({ user }) => {
    const rows = await host.db.query<{ address: string }>(
      `select address from sender_images where user_id = $1 order by address`,
      [user.id],
    )
    return json({ addresses: rows.map((row) => row.address) })
  })

  route("DELETE", "/senders/images", async ({ user, query }) => {
    await host.db.query(`delete from sender_images where user_id = $1 and address = $2`, [
      user.id,
      (query.get("address") ?? "").toLowerCase(),
    ])
    return new Response(null, { status: 204 })
  })
}
