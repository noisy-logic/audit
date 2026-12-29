/**
 * The assistant's move into its component (`components/assistant`), checked on the v2.1.0 fixture.
 * What v2.1.0 kept (the fixture restored as it left it, in `public`) and what the component holds
 * after the upgrade (in `component_assistant`) are read column by column: every conversation,
 * message, proposal, setting, preference, usage row, provider and passage, and the proposals'
 * notifications and preferences. Provider keys are compared by where they live, never by value.
 * The scenarios the fixture does not hold (digests, an upkeep comment, a digest message, a
 * workspace that never used AI) are written into a raw restore before it is migrated.
 */
import { DERIVED_UPGRADE } from "../../packages/application/src/search/ports.ts"
import { SQL } from "bun"

type Row = Record<string, unknown>
type Rows = ReadonlyArray<Row>

/** The tables core's assistant kept in `public`, which the core migration moves as they are. */
const MOVED_TABLES = [
  "ai_providers",
  "ai_settings",
  "ai_user_preferences",
  "ai_conversations",
  "ai_messages",
  "ai_proposals",
  "ai_usage",
  "embeddings",
] as const

/** Columns that left on purpose: the keys, sealed again as the component's secrets. */
const DROPPED: Readonly<Record<string, ReadonlyArray<string>>> = {
  ai_providers: ["key_ciphertext", "key_nonce"],
}

const withSql = async <A>(url: string, work: (sql: SQL) => Promise<A>): Promise<A> => {
  const sql = new SQL(url)
  try {
    return await work(sql)
  } finally {
    await sql.close()
  }
}

const sorted = (rows: Rows): Rows =>
  rows
    .map((row) => ({ row, key: JSON.stringify(row) }))
    .toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ row }) => row)

/** The columns v2.1.0's tables had, minus those dropped on purpose: what must arrive. */
export const readAssistantColumns = (v210Url: string) =>
  withSql(v210Url, async (sql) => {
    const columns: Record<string, ReadonlyArray<string>> = {}
    for (const table of MOVED_TABLES) {
      const rows = await sql<{ name: string }[]>`
        select column_name as name from information_schema.columns
        where table_schema = 'public' and table_name = ${table} order by ordinal_position`
      if (rows.length === 0) throw new Error(`the v2.1.0 restore has no ${table}`)
      columns[table] = rows
        .map((row) => row.name)
        .filter((name) => !(DROPPED[table] ?? []).includes(name))
    }
    return columns
  })

/**
 * Every row of the moved tables with `columns`, from `public` (v2.1.0) or the component's schema,
 * and the proposals' notifications and notification preferences, which changed kind. A vector is
 * read as its digest.
 */
export const readAssistantData = (
  databaseUrl: string,
  where: "v2.1.0" | "component",
  columns: Readonly<Record<string, ReadonlyArray<string>>>,
) =>
  withSql(databaseUrl, async (sql) => {
    const schema = where === "v2.1.0" ? "public" : "component_assistant"
    const data: Record<string, Rows> = {}
    for (const table of MOVED_TABLES) {
      const list = (columns[table] ?? [])
        .map((column) => (column === "vector" ? `md5(vector::text) as vector` : `"${column}"`))
        .join(", ")
      data[table] = sorted(await sql.unsafe<Row[]>(`select ${list} from ${schema}."${table}"`))
    }
    // A proposal's notification: same person, item, times and proposal; its summary is the title.
    data.proposal_notifications = sorted(
      where === "v2.1.0"
        ? await sql<Row[]>`
            select id, user_id, entity_id, actor_id, read_at, archived_at, created_at,
              payload ->> 'proposalId' as proposal, payload ->> 'summary' as summary
            from public.notifications where kind = 'ai_proposal'`
        : await sql<Row[]>`
            select id, user_id, entity_id, actor_id, read_at, archived_at, created_at,
              substring(payload ->> 'path' from '^/proposals/(.*)$') as proposal,
              payload ->> 'title' as summary
            from public.notifications where kind = 'assistant:proposal'`,
    )
    data.proposal_preferences = sorted(
      await sql<Row[]>`
        select user_id, channel, enabled from public.notification_prefs
        where kind = ${where === "v2.1.0" ? "ai_proposal" : "assistant:proposal"}`,
    )
    return data
  })

/** Where the two readings differ, one line per table. */
export const compareAssistantData = (
  before: Readonly<Record<string, Rows>>,
  after: Readonly<Record<string, Rows>>,
  options: { readonly skip?: ReadonlyArray<string> } = {},
): ReadonlyArray<string> =>
  Object.keys(before)
    .filter((table) => !(options.skip ?? []).includes(table))
    .flatMap((table) => {
      const was = JSON.stringify(before[table])
      const now = JSON.stringify(after[table])
      return was === now ? [] : [`${table}: ${was}\n    became ${now}`]
    })

/** Tables the fixture must hold rows of, or the comparison proves nothing about them. */
export const emptyAssistantTables = (data: Readonly<Record<string, Rows>>) =>
  Object.entries(data)
    .filter(([table, rows]) => rows.length === 0 && table !== "proposal_preferences")
    .map(([table]) => `${table}: the fixture holds none, so nothing is proven`)

/**
 * The passages after the first start's reindex, against v2.1.0's: a passage whose text is the
 * same keeps its vector (and row); one whose text changed has no vector, waiting for an admin's
 * reembed or the item's next change, as the component's reindex rule says. Nothing else changes.
 */
const passageKey = (row: Row) => `${String(row.entity_id)}:${String(row.chunk)}`

export const comparePassages = (before: Rows, after: Rows): ReadonlyArray<string> => {
  const now = new Map(after.map((row) => [passageKey(row), row]))
  const problems: Array<string> = []
  for (const was of before) {
    const is = now.get(passageKey(was))
    if (is === undefined) {
      problems.push(`passage ${passageKey(was)} is gone`)
      continue
    }
    if (is.content_hash === was.content_hash) {
      if (is.vector !== was.vector || is.model !== was.model || is.id !== was.id) {
        problems.push(`passage ${passageKey(was)} kept its text but not its vector`)
      }
    } else if (is.vector !== null || is.model !== null) {
      problems.push(`passage ${passageKey(was)} changed its text but kept a vector of the old one`)
    }
  }
  return problems
}

/** Every provider key v2.1.0 sealed is a component secret now, and none is left in a table. */
export const checkMovedKeys = async (v210Url: string, databaseUrl: string) => {
  const sealed = await withSql(
    v210Url,
    (sql) => sql<{ id: string; ciphertext: string }[]>`
      select id::text, key_ciphertext as ciphertext from public.ai_providers
      where key_ciphertext is not null`,
  )
  if (sealed.length === 0) throw new Error("the fixture holds no provider key")
  await withSql(databaseUrl, async (sql) => {
    for (const key of sealed) {
      const [secret] = await sql<{ ciphertext: string }[]>`
        select ciphertext from public.component_secrets
        where component_id = 'assistant' and user_id is null and name = ${`provider.${key.id}`}`
      if (secret === undefined) throw new Error(`provider ${key.id} lost its key`)
      if (secret.ciphertext === key.ciphertext) {
        throw new Error(`provider ${key.id}'s key was copied, not sealed again for the component`)
      }
    }
    const [left] = await sql<{ tables: string[] }[]>`
      select array_agg(table_name::text) as tables from information_schema.tables
      where table_schema = 'component_assistant' and table_name like 'moved_%'`
    if ((left?.tables ?? []).length > 0) {
      throw new Error(`the adoption left its holding tables: ${left?.tables?.join(", ")}`)
    }
  })
}

/**
 * Waits until the first start's work is done: the rebuild of the derived text ran, the assistant
 * handled every event it got (its passages follow the rebuild) and none of its jobs waits. A
 * disabled assistant keeps its events for when it is enabled: then only the rebuild is waited for.
 */
export const waitForAssistantIdle = (databaseUrl: string) =>
  withSql(databaseUrl, async (sql) => {
    const busy = async () => {
      const [row] = await sql<
        {
          rebuilt: boolean
          running: boolean
          events: number
          failed: number
          reindex: number
          embed: number
        }[]
      >`
        select
          exists (select 1 from public.derived_upgrades where name = ${DERIVED_UPGRADE}) as rebuilt,
          exists (select 1 from public.components where id = 'assistant' and status = 'enabled')
            as running,
          (select count(*)::int from public.component_events
            where component_id = 'assistant' and failed_at is null) as events,
          (select count(*)::int from public.component_events
            where component_id = 'assistant' and failed_at is not null) as failed,
          (select count(*)::int from pgboss.job
            where state in ('created', 'retry', 'active') and name = 'search.reindex') as reindex,
          (select count(*)::int from pgboss.job
            where state in ('created', 'retry', 'active') and name = 'component.job'
              and data ->> 'component' = 'assistant' and data ->> 'job' = 'embed') as embed`
      if (row === undefined) return true
      if (row.failed > 0) throw new Error("an event the assistant handles failed")
      return !row.rebuilt || row.reindex > 0 || (row.running && (row.events > 0 || row.embed > 0))
    }
    const deadline = Date.now() + 120_000
    while (await busy()) {
      if (Date.now() > deadline)
        throw new Error("the first start's reindex did not settle in 2 min")
      await Bun.sleep(500)
    }
  })

export interface Scenario {
  /** A project whose digest v2.1.0 posted to its public channel. */
  readonly digestProject: string
  readonly digestChannel: string
  /** A project whose digest had nowhere to post: its one public channel was deleted. */
  readonly strandedProject: string
  readonly enabledBy: string
  /** A doc comment v2.1.0's upkeep left, with the passage it quoted. */
  readonly upkeepComment: string
  readonly upkeepDoc: string
  readonly upkeepQuote: string
  /** A message v2.1.0's digest posted. */
  readonly digestMessage: string
}

const one = <A>(rows: ReadonlyArray<A>, what: string): A => {
  const [row] = rows
  if (row === undefined) throw new Error(`the fixture has no ${what}`)
  return row
}

/**
 * Writes into a raw v2.1.0 restore what its fixture lacks, as v2.1.0 stored it: Apollo's digest
 * on with its channel; Archive's digest on with its one public channel deleted; a doc comment
 * upkeep left; and a message a digest posted.
 */
export const writeScenario = (rawUrl: string): Promise<Scenario> =>
  withSql(rawUrl, async (sql) => {
    const owner = one(
      await sql<{ id: string }[]>`
        select user_id::text as id from workspace_members where role = 'owner'`,
      "owner",
    ).id
    const project = async (key: string) => {
      const row = one(
        await sql<{ project: string; channel: string }[]>`
          select p.id::text as project, c.id::text as channel from projects p
          join channels c on c.project_id = p.id and c.kind = 'public' where p.key = ${key}`,
        `project ${key} with a channel`,
      )
      await sql`update projects set ai_digest = true, ai_digest_enabled_by = ${owner}
        where id = ${row.project}`
      return row
    }
    const apollo = await project("APO")
    const archive = await project("OLD")
    await sql`update entities set deleted_at = now() where id = ${archive.channel}`
    const comment = one(
      await sql<{ id: string; doc: string; text: string }[]>`
        select c.id::text, c.target_id::text as doc, d.content_text as text from comments c
        join docs d on d.id = c.target_id where c.parent_comment_id is null
        order by c.id limit 1`,
      "doc comment",
    )
    const quote = comment.text.split(/\s+/).slice(0, 4).join(" ")
    await sql`update comments set ai = ${{ kind: "doc_upkeep", quote, status: "open" }}::jsonb
      where id = ${comment.id}`
    const message = one(
      await sql<{ id: string }[]>`
        select m.id::text from messages m where m.channel_id = ${apollo.channel}
          or m.thread_root_id is null order by m.channel_id = ${apollo.channel} desc, m.id limit 1`,
      "message",
    )
    await sql`update messages set generated_by = 'ai_digest' where id = ${message.id}`
    return {
      digestProject: apollo.project,
      digestChannel: apollo.channel,
      strandedProject: archive.project,
      enabledBy: owner,
      upkeepComment: comment.id,
      upkeepDoc: comment.doc,
      upkeepQuote: quote,
      digestMessage: message.id,
    }
  })

/**
 * After the scenario was migrated and the server started: Apollo's digest posts in the same
 * channel through a live delegation of the person who turned it on; Archive's stopped and its
 * person was told; the upkeep comment is the assistant's and its passage is never suggested
 * again; the digest message is the assistant's.
 */
export const checkScenario = (databaseUrl: string, scenario: Scenario) =>
  withSql(databaseUrl, async (sql) => {
    const problems: Array<string> = []
    const digests = await sql<{ project: string; enabled_by: string; channel: string }[]>`
      select d.project_id::text as project, d.enabled_by::text, d.channel_id::text as channel
      from component_assistant.ai_digests d
      join public.component_delegations g on g.id::text = d.delegation_id
      where g.component_id = 'assistant' and g.user_id = d.enabled_by and g.revoked_at is null`
    const expected = [
      {
        project: scenario.digestProject,
        enabled_by: scenario.enabledBy,
        channel: scenario.digestChannel,
      },
    ]
    if (JSON.stringify(digests) !== JSON.stringify(expected)) {
      problems.push(
        `digests: expected ${JSON.stringify(expected)}, found ${JSON.stringify(digests)}`,
      )
    }
    const told = await sql<{ n: number }[]>`
      select count(*)::int as n from public.notifications
      where kind = 'assistant:digest' and user_id = ${scenario.enabledBy}
        and group_key = ${`component:assistant:digest:${scenario.strandedProject}`}`
    if (told[0]?.n !== 1) problems.push("the person whose digest stopped was not told once")
    const suggestions = await sql<{ doc: string; quote: string; comment: string | null }[]>`
      select doc_id::text as doc, quote, comment_id::text as comment
      from component_assistant.ai_upkeep_suggestions`
    const suggested = {
      doc: scenario.upkeepDoc,
      quote: scenario.upkeepQuote,
      comment: scenario.upkeepComment,
    }
    if (JSON.stringify(suggestions) !== JSON.stringify([suggested])) {
      problems.push(
        `upkeep suggestions: expected ${JSON.stringify([suggested])}, found ${JSON.stringify(suggestions)}`,
      )
    }
    const marked = await sql<{ id: string }[]>`
      select id::text from public.comments where assisted_by = 'assistant'
      union all
      select id::text from public.messages where assisted_by = 'assistant'`
    const expectedMarks = [scenario.upkeepComment, scenario.digestMessage].toSorted()
    if (JSON.stringify(marked.map((row) => row.id).toSorted()) !== JSON.stringify(expectedMarks)) {
      problems.push(`marked as the assistant's: ${JSON.stringify(marked)}`)
    }
    const upkeepOn = await sql<{ n: number }[]>`
      select count(*)::int as n from component_assistant.ai_upkeep`
    if (upkeepOn[0]?.n !== 0) problems.push("upkeep is on for someone who never turned it on")
    return problems
  })

/**
 * Turns a raw v2.1.0 restore into a workspace that never used AI: no provider, no settings
 * switched on, no conversation, proposal, usage, preference or vector.
 */
export const eraseAiUse = (rawUrl: string) =>
  withSql(rawUrl, async (sql) => {
    await sql`delete from notifications where kind = 'ai_proposal'`
    await sql`delete from notification_prefs where kind = 'ai_proposal'`
    await sql`delete from ai_conversations`
    await sql`delete from ai_proposals`
    await sql`delete from ai_usage`
    await sql`delete from ai_user_preferences`
    await sql`update embeddings set vector = null, model = null`
    await sql`update ai_settings set enabled = false, default_provider_id = null,
      embedding_provider_id = null`
    await sql`delete from ai_providers`
  })

/** Whether the assistant component is enabled, and how many provider keys it holds. */
export const readAssistantState = (databaseUrl: string) =>
  withSql(databaseUrl, async (sql) => {
    const [row] = await sql<{ status: string | null; keys: number }[]>`
      select (select status from public.components where id = 'assistant') as status,
        (select count(*)::int from public.component_secrets where component_id = 'assistant') as keys`
    return { status: row?.status ?? null, keys: row?.keys ?? 0 }
  })

/**
 * The columns (not their order), constraints and indexes of `schema`, each row as text with the
 * schema's name taken out, so two schemas made the same way read the same.
 */
const readShape = async (tx: SQL, schema: string) => {
  const rows = async (query: string) =>
    (await tx.unsafe<Row[]>(query, [schema])).map((row) =>
      JSON.stringify(
        Object.fromEntries(
          Object.entries(row).map(([k, v]) => [k, String(v).replaceAll(`${schema}.`, "")]),
        ),
      ),
    )
  return {
    columns: await rows(
      `select table_name, column_name, data_type, udt_name, is_nullable, column_default
       from information_schema.columns where table_schema = $1`,
    ),
    constraints: await rows(
      `select t.relname as table, c.conname, pg_get_constraintdef(c.oid) as def
       from pg_constraint c join pg_class t on t.oid = c.conrelid
       join pg_namespace n on n.oid = t.relnamespace where n.nspname = $1`,
    ),
    indexes: await rows(
      "select tablename, indexname, indexdef from pg_indexes where schemaname = $1",
    ),
  }
}

/**
 * A component's first migration, run into a scratch schema of `databaseUrl` and rolled back,
 * against the schema the move left (`schema`): the same tables, columns, constraints and indexes.
 */
export const compareBaseline = (databaseUrl: string, schema: string, baselineSql: string) =>
  withSql(databaseUrl, async (sql) => {
    const scratch = `baseline_${schema}`
    const problems: Array<string> = []
    await sql
      .begin(async (tx) => {
        const moved = await readShape(tx, schema)
        await tx.unsafe(`create schema "${scratch}"`)
        await tx.unsafe(`set local search_path = "${scratch}", public`)
        await tx.unsafe(baselineSql)
        await tx.unsafe("set local search_path = public")
        const fresh = await readShape(tx, scratch)
        for (const kind of ["columns", "constraints", "indexes"] as const) {
          const a = new Set(fresh[kind])
          const b = new Set(moved[kind])
          for (const row of a)
            if (!b.has(row)) problems.push(`${kind} only in the baseline: ${row}`)
          for (const row of b) if (!a.has(row)) problems.push(`${kind} only once moved: ${row}`)
        }
        throw new RolledBack()
      })
      .catch((error: unknown) => {
        if (!(error instanceof RolledBack)) throw error
      })
    return problems
  })

class RolledBack extends Error {}
