/**
 * A component that uses every host API, for the component host tests. Each route returns what
 * the host gave it, so the tests can check the host through the real server. Its SDK import is
 * type-only, so copies built outside the repository need no dependencies.
 */
import type { ComponentServer } from "@audit/component-sdk/server"

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const server: ComponentServer = {
  activate: async (host) => {
    host.http.route("GET", "/notes", async () =>
      json(await host.db.query("select id, body from notes order by id")),
    )
    host.http.route("POST", "/notes", async ({ request, user, person }) => {
      const { text } = (await request.json()) as { text: string }
      const [row] = await host.db.query<{ id: number }>(
        "insert into notes (body, author) values ($1, $2) returning id",
        [text, user.id],
      )
      await host.trail.record({ action: "note.created", as: person, details: { id: row!.id } })
      return json(row, 201)
    })
    host.http.route("POST", "/notes/rollback", async ({ user }) => {
      try {
        await host.db.transaction(async (tx) => {
          await tx.query("insert into notes (body, author) values ($1, $2)", [
            "rolled back",
            user.id,
          ])
          throw new Error("undo")
        })
      } catch (error) {
        return json({ error: (error as Error).message })
      }
      return json({ error: null })
    })
    host.http.route("GET", "/search-path", async () =>
      json(
        await host.db.query("select current_setting('search_path') as path, current_user as role"),
      ),
    )
    host.http.route("GET", "/me", async ({ user }) => json(user))
    host.http.route("GET", "/users/:id", async ({ params }) =>
      json(await host.people.get(params.id!)),
    )
    host.http.route("GET", "/users-search", async ({ query }) => {
      try {
        return json(
          await host.people.search(
            query.get("viewer") ?? "",
            query.get("q") ?? "",
            Number(query.get("limit") ?? "10"),
          ),
        )
      } catch (error) {
        return json({ error: (error as Error).message })
      }
    })
    host.http.route("GET", "/teams", async ({ query }) =>
      json(await host.people.teams(query.get("viewer") ?? "")),
    )
    host.http.route("GET", "/can/:entityId", async ({ params, user }) =>
      json({ can: await host.people.can(user.id, "entity.read", params.entityId!) }),
    )
    host.http.route("GET", "/allowed/:action", async ({ params, query, user }) => {
      const ids = (query.get("ids") ?? "").split(",")
      const one = await Promise.all(ids.map((id) => host.people.can(user.id, params.action!, id)))
      return json({
        allowed: await host.people.allowed(user.id, params.action!, ids),
        can: ids.filter((_, index) => one[index]),
      })
    })
    host.http.route("PUT", "/secrets/:name", async ({ params, request }) => {
      await host.secrets.set(params.name!, await request.text())
      return new Response(null, { status: 204 })
    })
    host.http.route("GET", "/secrets/:name", async ({ params }) =>
      json({ value: await host.secrets.get(params.name!) }),
    )
    host.http.route("DELETE", "/secrets/:name", async ({ params }) => {
      await host.secrets.delete(params.name!)
      return new Response(null, { status: 204 })
    })
    host.http.route("POST", "/jobs", async ({ request }) => {
      await host.jobs.enqueue("record", await request.json())
      return new Response(null, { status: 202 })
    })
    host.http.route("POST", "/notify", async ({ user }) => {
      await host.notifications.send({
        userId: user.id,
        title: "Probe says hello",
        body: "A note arrived",
        path: "/notes/1",
        groupKey: "hello",
      })
      return new Response(null, { status: 204 })
    })
    // Whether its places apply, per person: `/away` turns them off for the caller, live.
    const away = new Set<string>()
    host.http.route("GET", "/available", async ({ user }) => json({ on: !away.has(user.id) }))
    host.http.route("POST", "/away", async ({ request, user }) => {
      const { on } = (await request.json()) as { on: boolean }
      if (on) away.add(user.id)
      else away.delete(user.id)
      await host.realtime.publish({ to: "user", userId: user.id }, "available", { on: !on })
      return new Response(null, { status: 204 })
    })
    host.http.route("POST", "/realtime/:userId", async ({ params }) => {
      await host.realtime.publish({ to: "user", userId: params.userId! }, "notes", { count: 1 })
      return new Response(null, { status: 204 })
    })
    // Marks on tasks' cards: every task gets one, of the current generation; `/marks/next` changes
    // them live. Refuses more than the 100 tasks a call may hold, and counts what was asked.
    let generation = 0
    let marking = true
    const asked = { calls: 0, tasks: 0, largest: 0 }
    host.http.route("POST", "/marks", async ({ request }) => {
      const { taskIds } = (await request.json()) as { taskIds: ReadonlyArray<string> }
      if (taskIds.length > 100) return json({ error: "too many" }, 400)
      asked.calls++
      asked.tasks += taskIds.length
      asked.largest = Math.max(asked.largest, taskIds.length)
      return json({ generation, marking })
    })
    host.http.route("GET", "/marks/asked", async () => json(asked))
    // Off, it answers no marks, still asked: a board with the component and without its marks.
    host.http.route("POST", "/marks/mode", async ({ request, user }) => {
      marking = ((await request.json()) as { on: boolean }).on
      await host.realtime.publish({ to: "user", userId: user.id }, "marks", { marking })
      return new Response(null, { status: 204 })
    })
    host.http.route("POST", "/marks/next", async ({ user }) => {
      generation++
      await host.realtime.publish({ to: "user", userId: user.id }, "marks", { generation })
      return new Response(null, { status: 204 })
    })
    host.http.route("GET", "/resolve/:host", async ({ params }) => {
      try {
        return json({ addresses: await host.net.resolvePublic(params.host!) })
      } catch (error) {
        return json({ error: (error as Error).message }, 400)
      }
    })
    host.http.route("GET", "/info", async () =>
      json({ id: host.id, version: host.version, url: host.url }),
    )
    host.http.route("GET", "/throw", async () => {
      throw new Error("the handler exploded")
    })
    host.http.route("GET", "/slow", async () => {
      await Bun.sleep(60_000)
      return json({})
    })
    host.http.hook("POST", "/incoming", async ({ request }) => {
      const expected = await host.secrets.get("hook-token")
      if (expected === null || request.headers.get("x-probe-token") !== expected) {
        return new Response(null, { status: 401 })
      }
      const { text } = (await request.json()) as { text: string }
      await host.db.query("insert into job_runs (text) values ($1)", [`hook:${text}`])
      return new Response(null, { status: 204 })
    })

    host.jobs.handle("record", async (data) => {
      const { text } = data as { text: string }
      await host.db.query("insert into job_runs (text) values ($1)", [text])
    })
    host.jobs.handle("tick", async () => {})
    await host.jobs.schedule("tick", "0 3 * * *", { from: "cron" })

    host.events.on("ProfileUpdated", async (event) => {
      await host.db.query("insert into seen_events (type, entity_id) values ($1, $2)", [
        event.type,
        event.entityId,
      ])
    })

    host.search.provide(async ({ text, limit }) => {
      if (text === "slow") await Bun.sleep(60_000)
      const rows = await host.db.query<{ id: number; body: string; created_at: Date }>(
        "select id, body, created_at from notes where body ilike $1 order by id limit $2",
        [`%${text}%`, limit],
      )
      return rows.map((row) => ({
        id: String(row.id),
        title: row.body,
        snippet: row.body,
        path: `/notes/${row.id}`,
        updatedAt: new Date(row.created_at),
      }))
    })

    host.log.info("probe activated", { version: host.version })
    return async () => {
      host.log.info("probe stopped")
    }
  },
}

export default server
