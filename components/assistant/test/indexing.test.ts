/**
 * Keeping the index in step with core's, on the test host: a passage whose text did not change is
 * not embedded again, and one embedded by another model is.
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

const indexed = async (itemId: string) => {
  await world.host.emit({
    type: "ItemsIndexed",
    entityId: null,
    projectId: null,
    actorId: null,
    data: { items: [{ id: itemId }], reason: "edited" },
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
  await indexed(doc)
  expect(embeddingRequests()).toBe(first + 1)
  expect(
    await world.host.sql`select distinct model from embeddings where entity_id = ${doc}`,
  ).toEqual([{ model: "test-embed-2" }])
})
