import { defineComponent } from "@audit/component-sdk/server"

export default defineComponent({
  register: (host) => {
    // GET /api/components/hello/greeting, for signed-in people.
    host.http.route("GET", "/greeting", async ({ user }) => {
      const greeting = (await host.settings.workspace.get<string>("greeting")) ?? "Hello"
      const [visit] = await host.db.query<{ count: number }>(
        `insert into visits (user_id, count) values ($1, 1)
         on conflict (user_id) do update set count = visits.count + 1
         returning count`,
        [user.id],
      )
      return Response.json({ text: `${greeting}, ${user.name}!`, visits: visit?.count ?? 1 })
    })
  },
})
