#!/usr/bin/env bun
/**
 * `bun run --cwd components/graph bench [path]`: times the graph over 100,000 links on a test server
 * (`TEST_DATABASE_URL`). It makes 5,000 docs, links each to 20 others (100,000 wikilinks), and asks
 * as a member, whose every read is checked for access: the workspace's graph of every doc
 * (5,000 nodes, 100,000 edges) and a doc's neighbourhood two links deep. Prints p50 and p95 per
 * question. `path` is the graph's address, `/api/components/graph/graph` by default.
 */
import { createDoc } from "@audit/application/docs/commands"
import { startTestServer } from "@audit/component-sdk/testing/server"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { runAs } from "@audit/testkit/fixtures"

const DOCS = 5000
const LINKS_PER_DOC = 20
const ROUNDS = Number(process.env.ROUNDS ?? 10)

const path = process.argv[2] ?? "/api/components/graph/graph"
const server = await startTestServer(
  path.startsWith("/api/components/graph/") ? { enable: ["graph"] } : {},
)
try {
  const { cookie } = await server.addMember("Mia")
  const ids: Array<string> = []
  for (let start = 0; start < DOCS; start += 50) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(50, DOCS - start) }, (_, index) =>
        runAs(
          server.db,
          server.owner.actor,
        )(
          createDoc.execute({
            parentId: WORKSPACE_SPACE_ID as EntityId,
            title: `Doc ${start + index}`,
          }),
        ),
      ),
    )
    ids.push(...batch.map((doc) => doc.id))
  }
  // Each doc links to the 20 docs at fixed pseudo-random offsets: no link twice, none to itself.
  await server.db.superuser`
    insert into public."references" (source_id, target_id, kind)
    select s.id, t.id, 'wikilink'
    from unnest(${ids}::uuid[]) with ordinality as s(id, n)
    cross join generate_series(1, ${LINKS_PER_DOC}) as k(step)
    join unnest(${ids}::uuid[]) with ordinality as t(id, n)
      on t.n = 1 + ((s.n - 1 + k.step * 241) % ${DOCS})`
  // Fresh statistics, as a database that has run a while has them: the planner then sees 5,000
  // docs and 100,000 links, not the empty tables it started with.
  await server.db.superuser`analyze`
  const [{ count }] = await server.db.superuser<{ count: number }[]>`
    select count(*)::int as count from public."references"`
  console.log(`${DOCS} docs, ${count} links; asking ${path}`)

  const percentile = (sorted: ReadonlyArray<number>, p: number) =>
    sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0
  const time = async (label: string, query: string) => {
    const samples: Array<number> = []
    let shape = ""
    for (let round = 0; round < ROUNDS + 2; round++) {
      const started = performance.now()
      const response = await server.fetch("GET", `${path}?${query}`, cookie)
      const body = (await response.json()) as {
        nodes: ReadonlyArray<unknown>
        edges: ReadonlyArray<unknown>
      }
      const elapsed = performance.now() - started
      if (response.status !== 200) throw new Error(`${label}: ${response.status}`)
      shape = `${body.nodes.length} nodes, ${body.edges.length} edges`
      if (round >= 2) samples.push(elapsed)
    }
    const sorted = samples.toSorted((a, b) => a - b)
    console.log(
      `${label.padEnd(22)} ${shape.padEnd(28)} p50=${percentile(sorted, 0.5).toFixed(0)} ms  p95=${percentile(sorted, 0.95).toFixed(0)} ms`,
    )
  }
  await time("workspace, every doc", "types=doc&limit=5000")
  await time("neighbourhood, depth 2", `root=${ids[0]}&depth=2&types=doc`)
} finally {
  await server.stop()
}
