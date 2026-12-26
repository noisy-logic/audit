/**
 * The calendar's move into its component (`components/calendar`), checked on the v2.1.0 fixture:
 * every calendar, event, recurrence exception, answer, reminder, feed address and link reads the
 * same before the upgrade (the fixture restored as v2.1.0 left it, in `public`) and after it (in
 * `component_calendar`); a freshly migrated database has the same schema as the upgraded one; and
 * a reminder due before, during or after the upgrade arrives exactly once.
 */
import { SQL } from "bun"

type Rows = ReadonlyArray<Record<string, unknown>>

/** Whatever v2.1.0's calendar kept, read from `schema` with the feed tokens where they live. */
export const readCalendarData = async (
  databaseUrl: string,
  where: "v2.1.0" | "component",
): Promise<Record<string, Rows>> => {
  const schema = where === "v2.1.0" ? "public" : "component_calendar"
  const sql = new SQL(databaseUrl)
  try {
    const read = (query: string) => sql.unsafe<Array<Record<string, unknown>>>(query)
    return {
      calendars: await read(
        `select id, project_id, owner_user_id, team_id, name, color from ${schema}.calendars order by id`,
      ),
      events: await read(
        `select id, calendar_id, starts_at, ends_at, all_day, timezone, rrule, exdates,
           recurrence_parent_id, original_start, location, description
         from ${schema}.events order by id`,
      ),
      answers: await read(
        `select event_id, principal_type, principal_id, response from ${schema}.event_attendees
         order by event_id, principal_type, principal_id`,
      ),
      reminders: await read(
        `select event_id, minutes_before from ${schema}.event_reminders order by event_id, minutes_before`,
      ),
      feeds: await read(
        where === "v2.1.0"
          ? `select user_id, ical_token_hash as token_hash from public.user_profiles
             where ical_token_hash is not null order by user_id`
          : "select user_id, token_hash from component_calendar.feed_tokens order by user_id",
      ),
      // Core's side: the items themselves, their grants and what they are scheduled for.
      items: await read(
        `select id, type, title, parent_id, project_id, created_by, restricted, version, deleted_at
         from public.entities where type in ('calendar', 'event') order by id`,
      ),
      grants: await read(
        `select a.resource_id, a.principal_type, a.principal_id, a.principal_role, a.role
         from public.access_entries a join public.entities e on e.id = a.resource_id
         where e.type in ('calendar', 'event') order by 1, 2, 3, 4`,
      ),
      links: await read(
        `select source_id, target_id, kind from public."references"
         where kind = 'scheduled_for' order by source_id, target_id`,
      ),
    }
  } finally {
    await sql.close()
  }
}

/** Where the two readings differ, one line per table. */
export const compareCalendarData = (
  before: Record<string, Rows>,
  after: Record<string, Rows>,
): ReadonlyArray<string> =>
  Object.keys(before).flatMap((table) => {
    const was = JSON.stringify(before[table])
    const now = JSON.stringify(after[table])
    if ((before[table]?.length ?? 0) === 0 && table !== "feeds") {
      return [`${table}: the fixture holds none, so nothing is proven`]
    }
    return was === now ? [] : [`${table}: ${was}\n    became ${now}`]
  })

/** Tables, columns, constraints, indexes, functions, triggers and grants outside pg-boss. */
export const readSchema = async (databaseUrl: string): Promise<Record<string, Rows>> => {
  const sql = new SQL(databaseUrl)
  const own = "not in ('pg_catalog', 'information_schema', 'pg_toast', 'pgboss')"
  try {
    const read = (query: string) => sql.unsafe<Array<Record<string, unknown>>>(query)
    return {
      columns: await read(
        `select table_schema, table_name, column_name, data_type, udt_name, is_nullable,
           column_default
         from information_schema.columns where table_schema ${own}
         order by table_schema, table_name, column_name`,
      ),
      constraints: await read(
        `select n.nspname as schema, t.relname as table, c.conname, pg_get_constraintdef(c.oid) as def
         from pg_constraint c join pg_class t on t.oid = c.conrelid
         join pg_namespace n on n.oid = t.relnamespace
         where n.nspname ${own} order by 1, 2, 3`,
      ),
      indexes: await read(
        `select schemaname, tablename, indexname, indexdef from pg_indexes
         where schemaname ${own} order by 1, 2, 3`,
      ),
      functions: await read(
        `select n.nspname as schema, p.proname, pg_get_function_identity_arguments(p.oid) as args,
           md5(pg_get_functiondef(p.oid)) as body
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname ${own} and p.prokind in ('f', 'p') order by 1, 2, 3`,
      ),
      triggers: await read(
        `select n.nspname as schema, c.relname as table, t.tgname, pg_get_triggerdef(t.oid) as def
         from pg_trigger t join pg_class c on c.oid = t.tgrelid
         join pg_namespace n on n.oid = c.relnamespace
         where not t.tgisinternal and n.nspname ${own} order by 1, 2, 3`,
      ),
      grants: await read(
        `select table_schema, table_name, grantee, privilege_type
         from information_schema.role_table_grants where table_schema ${own}
           and grantee not in ('postgres', 'audit') order by 1, 2, 3, 4`,
      ),
      schemaGrants: await read(
        `select nspname, nspacl::text as acl from pg_namespace where nspname ${own}
           and nspname not like 'pg_temp%' and nspname not like 'pg_toast_temp%' order by 1`,
      ),
    }
  } finally {
    await sql.close()
  }
}

/** Where two schemas differ: every row only one of them has, by kind. */
export const compareSchemas = (
  fresh: Record<string, Rows>,
  upgraded: Record<string, Rows>,
): ReadonlyArray<string> =>
  Object.keys(fresh).flatMap((kind) => {
    const a = new Set((fresh[kind] ?? []).map((row) => JSON.stringify(row)))
    const b = new Set((upgraded[kind] ?? []).map((row) => JSON.stringify(row)))
    return [
      ...[...a].filter((row) => !b.has(row)).map((row) => `${kind} only when fresh: ${row}`),
      ...[...b].filter((row) => !a.has(row)).map((row) => `${kind} only when upgraded: ${row}`),
    ]
  })

/**
 * The reminders of `eventId` people received, whether the built-in calendar sent them or the
 * component (whose group keys core scopes as `component:calendar:…`), and its reminder jobs still
 * queued (other jobs name it too).
 */
export const readReminders = async (databaseUrl: string, eventId: string) => {
  const sql = new SQL(databaseUrl)
  try {
    const sent = await sql<Array<{ user_id: string; group_key: string }>>`
      select user_id::text, group_key from public.notifications
      where kind = 'event_reminder'
        and (group_key like ${`event_reminder:${eventId}:%`}
          or group_key like ${`component:calendar:event_reminder:${eventId}:%`})
      order by group_key, user_id`
    const queued = await sql<Array<{ start_after: Date; data: string }>>`
      select start_after, data::text from pgboss.job
      where data::text like ${`%${eventId}%`} and data::text like '%minutesBefore%'
        and state in ('created', 'retry', 'active')
      order by start_after`
    return { sent, queued }
  } finally {
    await sql.close()
  }
}
