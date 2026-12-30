/**
 * Keeping the index in step with core's, on the test host: a passage whose text did not change is
 * not embedded again, and one embedded by another model is. A rebuild of core's text (an
 * upgrade's) asks no provider: a passage whose text changed waits for its vector, and the admin
 * hears of it in the log and the reembed status.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { call, configure, coreItem, makeWorld, type World } from "./support/host.ts"

let world: World
let providerId: string

beforeAll(async () => {
  world = await makeWorld()
  providerId = await configure(world)
  // The provider's vectors are 8 long: embedding everything again fits the column to them.
  await call(world, world.owner, "POST", "/admin/reembed")
  await world.host.runJobs()
  await world.host.runJobs()
})

afterAll(async () => {
  await world.stop()
  await world.host.close()
})

/** Requests that reached the embedding endpoint: every request but the chat ones. */
const embeddingRequests = () => world.model.authorizations.length - world.model.prompts.length

const indexed = async (itemId: string, reason: "edited" | "reindex" = "edited") => {
  await world.host.emit({
    type: "ItemsIndexed",
    entityId: null,
    projectId: null,
    actorId: null,
    data: { items: [{ id: itemId }], reason },
  })
  await world.host.runJobs()
}

test("an unchanged passage is not embedded again; one embedded by another model is", async () => {
  const doc = await coreItem(world, {
    type: "doc",
    title: "Runbook",
    text: "Restart the server.",
    createdBy: world.owner.id,
  })
  await indexed(doc)
  const first = embeddingRequests()
  expect(first).toBeGreaterThan(0)

  await indexed(doc)
  expect(embeddingRequests()).toBe(first)

  expect(
    (
      await call(world, world.owner, "PATCH", `/admin/providers/${providerId}`, {
        embeddingModel: "test-embed-2",
      })
    ).status,
  ).toBe(200)
  // One more asked the new model how long its vectors are.
  const changed = embeddingRequests()
  await indexed(doc)
  expect(embeddingRequests()).toBe(changed + 1)
  expect(
    await world.host.sql`select distinct model from embeddings where entity_id = ${doc}`,
  ).toEqual([{ model: "test-embed-2" }])
})

test("a passage the rebuild changed waits for its vector, and the admin is told", async () => {
  const doc = await coreItem(world, {
    type: "doc",
    title: "Checklist",
    text: "Check the backups.",
    createdBy: world.owner.id,
  })
  await indexed(doc)
  const embedded = embeddingRequests()
  const item = world.host.itemStore.get(doc)
  if (item === undefined) throw new Error("the doc is gone")
  world.host.itemStore.set(doc, { ...item, text: "Check the backups twice." })
  const warnings = world.host.logs.filter((entry) => entry.level === "warn").length

  await indexed(doc, "reindex")
  expect(embeddingRequests()).toBe(embedded)
  expect(
    await world.host
      .sql`select text, vector is null as waiting from embeddings where entity_id = ${doc}`,
  ).toEqual([{ text: "Checklist\nCheck the backups twice.", waiting: true }])
  const told = world.host.logs.filter((entry) => entry.level === "warn").slice(warnings)
  expect(told.map((entry) => entry.message)).toEqual([
    expect.stringContaining("1 passage(s) changed when the search text was rebuilt"),
  ])
  const status = await call(world, world.owner, "GET", "/admin/reembed")
  expect(status.body).toMatchObject({ waiting: 1 })

  await indexed(doc)
  expect(embeddingRequests()).toBe(embedded + 1)
  expect(
    await world.host.sql`select vector is null as waiting from embeddings where entity_id = ${doc}`,
  ).toEqual([{ waiting: false }])
})

test("a run that read an older text and writes last does not put it back over a newer one", async () => {
  const doc = await coreItem(world, {
    type: "doc",
    title: "Plan",
    text: "Version one.",
    createdBy: world.owner.id,
  })
  const waitingLocks = async (other: boolean) => {
    const [row] = await world.host.sql<Array<{ n: number }>>`
      select count(*)::int as n from pg_locks
      where locktype = 'advisory' and not granted and (objid = 4243) = ${!other}`
    return row!.n > 0
  }
  // The first run's write of the old text waits on a lock the test holds, after it read the text.
  const held = await world.host.sql.reserve()
  await held`select pg_advisory_lock(4243)`
  await world.host.sql.unsafe(`
    create function hold_old_text() returns trigger language plpgsql as $$
      begin perform pg_advisory_xact_lock(4243); return new; end $$;
    create trigger hold_old_text before insert or update on embeddings for each row
      when (new.text like '%Version one%') execute function hold_old_text();`)
  try {
    await world.host.emit({
      type: "ItemsIndexed",
      entityId: null,
      projectId: null,
      actorId: null,
      data: { items: [{ id: doc }], reason: "edited" },
    })
    const first = world.host.runJobs()
    while (!(await waitingLocks(false))) await Bun.sleep(20)

    // The doc changes and its own run starts: it ends, or waits for the first.
    const item = world.host.itemStore.get(doc)
    if (item === undefined) throw new Error("the doc is gone")
    world.host.itemStore.set(doc, { ...item, text: "Version two." })
    await world.host.emit({
      type: "ItemsIndexed",
      entityId: null,
      projectId: null,
      actorId: null,
      data: { items: [{ id: doc }], reason: "edited" },
    })
    let secondDone = false
    const second = world.host.runJobs().finally(() => {
      secondDone = true
    })
    while (!secondDone && !(await waitingLocks(true))) await Bun.sleep(20)

    await held`select pg_advisory_unlock(4243)`
    expect([...(await first), ...(await second)]).toEqual([])
  } finally {
    await held`select pg_advisory_unlock_all()`
    held.release()
    await world.host.sql.unsafe(`
      drop trigger hold_old_text on embeddings;
      drop function hold_old_text();`)
  }
  expect(await world.host.sql`select text from embeddings where entity_id = ${doc}`).toEqual([
    { text: "Plan\nVersion two." },
  ])
})
