/** People: recipient suggestions from the person's own mail. */
import type { MailContext } from "../context.ts"
import { json, limitParam, router } from "../http/respond.ts"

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
    return json({
      contacts: rows.map((row) => ({
        name: row.name ?? "",
        address: row.address,
        source: "mail" as const,
      })),
    })
  })
}
