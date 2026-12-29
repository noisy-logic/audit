/**
 * The built-in features that became components, and how each bundled component takes over its
 * data at start (`adoptBundledComponents`). This is the one file of core that names them (the
 * dependency-rule test); core runs no built-in feature any more.
 */
import type { Adoption } from "@audit/application/components/adoption"
import type { AdoptionTransaction } from "@audit/application/components/ports"

/**
 * The assistant's step of its adoption: the provider keys core sealed become the component's
 * secrets (`provider.<id>`), sealed again without their plain text being written anywhere; a key
 * that no longer opens leaves its provider without one, for an admin to enter again. Each digest
 * gets the delegation of the person who turned it on, as turning it on in the component gives.
 */
const moveAssistant = async (tx: AdoptionTransaction) => {
  const keys = await tx.query(
    "select provider_id::text as id, key_ciphertext, key_nonce from component_assistant.moved_provider_keys",
  )
  for (const key of keys) {
    const sealed = await tx.reseal(
      { ciphertext: String(key.key_ciphertext), nonce: String(key.key_nonce) },
      "ai-key",
      "component:assistant",
    )
    if (sealed === null) {
      await tx.query(
        "update component_assistant.ai_providers set key_last4 = null where id = $1::uuid",
        [key.id],
      )
      continue
    }
    await tx.query(
      `delete from public.component_secrets
       where component_id = 'assistant' and user_id is null and name = $1`,
      [`provider.${String(key.id)}`],
    )
    await tx.query(
      `insert into public.component_secrets (component_id, user_id, name, ciphertext, nonce)
       values ('assistant', null, $1, $2, $3)`,
      [`provider.${String(key.id)}`, sealed.ciphertext, sealed.nonce],
    )
  }
  await tx.query("drop table component_assistant.moved_provider_keys")

  const digests = await tx.query(
    `select m.project_id::text as project_id, m.enabled_by::text as enabled_by,
       m.channel_id::text as channel_id, p.name
     from component_assistant.moved_digests m join public.projects p on p.id = m.project_id`,
  )
  for (const digest of digests) {
    const [delegation] = await tx.query(
      `insert into public.component_delegations (component_id, user_id, purpose)
       values ('assistant', $1::uuid, left($2, 200)) returning id::text as id`,
      [digest.enabled_by, `Weekly digest of ${String(digest.name)}`],
    )
    await tx.query(
      `insert into component_assistant.ai_digests (project_id, enabled_by, delegation_id, channel_id)
       values ($1::uuid, $2::uuid, $3, $4::uuid)`,
      [digest.project_id, digest.enabled_by, delegation?.id, digest.channel_id],
    )
  }
  await tx.query("drop table component_assistant.moved_digests")
}

/**
 * Features whose data their bundled component takes over at start, once the core migration moved
 * their tables.
 */
export const adoptions: ReadonlyArray<Adoption> = [
  {
    // Calendar: the core migration moved its tables, the feed tokens and the queued reminders.
    // It starts enabled where it was in use: any event, a calendar outside a project (a person's
    // or a team's) or a feed address. Project calendars alone are what every project got.
    componentId: "calendar",
    baseline: ["0001_calendar.sql"],
    enabled: `select exists (select 1 from component_calendar.events)
      or exists (select 1 from component_calendar.calendars where project_id is null)
      or exists (select 1 from component_calendar.feed_tokens) as enabled`,
  },
  {
    // Assistant: the core migration moved its tables, the digests, upkeep's suggestions and the
    // proposals' notifications. It starts enabled where AI was in use: switched on, with a
    // provider to answer.
    componentId: "assistant",
    baseline: ["0001_assistant.sql"],
    enabled: `select exists (select 1 from component_assistant.ai_settings s
      where s.enabled and s.default_provider_id is not null) as enabled`,
    move: moveAssistant,
  },
  {
    // Graph: it kept nothing of its own; the core migration made its schema and its empty table of
    // saved layouts. Every set-up workspace had the graph, so it starts enabled where a workspace
    // exists, and off on a database no one has set up yet.
    componentId: "graph",
    baseline: ["0001_graph.sql"],
    enabled: "select exists (select 1 from public.workspace) as enabled",
  },
]
