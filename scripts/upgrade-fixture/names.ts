/**
 * v3.0.0 addresses projects by a slug made from their name instead of a key. What the upgrade must
 * show of the v2.1.0 fixture: every project has the slug its name gives (the next number when an
 * older project has it, in any script), every stored link and mention still opens the item it
 * opened, by the new name, and task notifications name the task by its project's current name.
 *
 * The slugs are what `@audit/domain/projects/slug` makes of the names, which the migration does in
 * SQL: comparing the two is the check that both agree.
 */
import { SQL } from "bun"
import { taskRef } from "../../packages/domain/src/projects/refs.ts"
import { nextFreeSlug, slugify } from "../../packages/domain/src/projects/slug.ts"
import type { Expected } from "./assertions.ts"
import type { Session } from "./client.ts"

/**
 * Projects v2.1.0 allowed, added to a raw restore of the fixture before it migrates: names that
 * make one slug, names in other scripts, names without a letter or digit, one too long, and one
 * that takes the slug of a project of the fixture. Each copies the fixture's first project.
 */
export const EXTRA_PROJECTS: ReadonlyArray<{ readonly key: string; readonly name: string }> = [
  { key: "SPA", name: "São Paulo" },
  { key: "SPB", name: "Sao Paulo" },
  { key: "SPC", name: "SÃO -- PAULO!" },
  { key: "MSK", name: "Москва Офис" },
  { key: "TKY", name: "東京 チーム" },
  { key: "DLH", name: "दिल्ली टीम" },
  { key: "CAI", name: "فريق القاهرة" },
  { key: "TLV", name: "צוות תל אביב" },
  { key: "ATH", name: "Ομάδα Αθήνας" },
  { key: "STR", name: "Straße & Œuvre" },
  { key: "RKT", name: "🚀 🚀" },
  { key: "BNG", name: "!!!" },
  { key: "LNG", name: `Quarterly ${"planning ".repeat(8)}review` },
  { key: "APOX", name: "APOLLO" },
]

const withSql = async <A>(url: string, work: (sql: SQL) => Promise<A>) => {
  const sql = new SQL(url)
  try {
    return await work(sql)
  } finally {
    await sql.close()
  }
}

/** Adds `EXTRA_PROJECTS` to a v2.1.0 database (not migrated), each created after the last one. */
export const addProjects = (url: string) =>
  withSql(url, async (sql) => {
    const [template] = await sql<{ id: string }[]>`
      select p.id from projects p join entities e on e.id = p.id order by e.created_at, p.id limit 1`
    if (template === undefined) throw new Error("the fixture has no project")
    for (const [index, project] of EXTRA_PROJECTS.entries()) {
      const [{ id }] = await sql<{ id: string }[]>`select uuidv7() as id`
      const at = new Date(Date.UTC(2030, 0, 1, 0, 0, index))
      await sql`
        insert into entities
        select (jsonb_populate_record(null::entities, to_jsonb(e) - 'search' || jsonb_build_object(
          'id', ${id}::uuid, 'title', ${project.name}::text, 'search_text', ${project.name}::text,
          'access_path', array[${id}::uuid], 'created_at', ${at}::timestamptz))).*
        from entities e where e.id = ${template.id}`
      await sql`
        insert into projects
        select (jsonb_populate_record(null::projects, to_jsonb(p) || jsonb_build_object(
          'id', ${id}::uuid, 'key', ${project.key}::text, 'name', ${project.name}::text))).*
        from projects p where p.id = ${template.id}`
    }
  })

/** What v2.1.0 kept that the upgrade converts, read from a database before it migrates. */
export interface BeforeUpgrade {
  /** Oldest first. */
  readonly projects: ReadonlyArray<{
    readonly id: string
    readonly key: string
    readonly name: string
  }>
  /** Task notifications that named the task by its key, with the project and number it names. */
  readonly keyed: ReadonlyArray<{
    readonly id: string
    readonly project_id: string
    readonly number: string
  }>
}

export const readBeforeUpgrade = (url: string): Promise<BeforeUpgrade> =>
  withSql(url, async (sql) => ({
    projects: await sql<{ id: string; key: string; name: string }[]>`
      select p.id, p.key, p.name from projects p join entities e on e.id = p.id
      order by e.created_at, p.id`,
    keyed: await sql<{ id: string; project_id: string; number: string }[]>`
      select n.id, p.id as project_id, split_part(n.payload ->> 'taskKey', '-', 2) as number
      from notifications n join projects p on p.key = split_part(n.payload ->> 'taskKey', '-', 1)
      where n.payload ? 'taskKey'`,
  }))

/**
 * What v2.1.0 answered, as v3.0.0 names it: a project's channel that was named after its key
 * (`apo`) is named after its slug (`apollo`), read from the upgraded database at `after`.
 */
export const asNamedBySlug = async <E extends Expected>(
  expected: E,
  before: BeforeUpgrade,
  after: string,
): Promise<E> => {
  const slugs = new Map(
    (
      await withSql(
        after,
        (sql) => sql<{ id: string; slug: string }[]>`select id, slug from projects`,
      )
    ).map((row) => [row.id, row.slug]),
  )
  const renamed = new Map(
    before.projects.flatMap((project) => {
      const slug = slugs.get(project.id)
      return slug === undefined ? [] : [[project.key.toLowerCase(), slug] as const]
    }),
  )
  const lists = Object.fromEntries(
    Object.entries(expected.lists).map(([person, shown]) => [
      person,
      {
        ...shown,
        ...(shown.channels === undefined
          ? {}
          : { channels: shown.channels.map((name) => renamed.get(name) ?? name).toSorted() }),
      },
    ]),
  )
  return { ...expected, lists }
}

/**
 * Every project of the migrated database at `after` has the slug its name before gives, oldest
 * first taking it; the key is gone.
 */
export const checkSlugs = async (before: BeforeUpgrade, after: string) => {
  const old = before.projects
  const now = new Map(
    (
      await withSql(
        after,
        (sql) => sql<{ id: string; slug: string }[]>`select id, slug from projects`,
      )
    ).map((row) => [row.id, row.slug]),
  )
  const taken = new Set<string>()
  const problems: Array<string> = []
  for (const project of old) {
    const expected = nextFreeSlug(slugify(project.name), (slug) => taken.has(slug))
    taken.add(expected)
    const actual = now.get(project.id)
    if (actual !== expected) problems.push(`${project.name}: expected ${expected}, got ${actual}`)
  }
  const keyColumn = await withSql(
    after,
    (sql) => sql`select 1 from information_schema.columns
      where table_name = 'projects' and column_name = 'key'`,
  )
  if (keyColumn.length > 0) problems.push("projects still have a key column")
  if (problems.length > 0) throw new Error(`project slugs:\n  ${problems.join("\n  ")}`)
  return old.length
}

/**
 * Every task notification v2.1.0 named by its key holds the task's project and number after the
 * upgrade (`after`), and no key.
 */
export const checkStoredNotifications = async (before: BeforeUpgrade, after: string) => {
  const keyed = before.keyed
  const now = new Map(
    (
      await withSql(
        after,
        (sql) => sql<{ id: string; payload: Record<string, unknown> }[]>`
          select id, payload from notifications where payload ? 'projectId' or payload ? 'taskKey'`,
      )
    ).map((row) => [row.id, row.payload]),
  )
  const problems = keyed.flatMap((row) => {
    const payload = now.get(row.id)
    return payload?.projectId === row.project_id &&
      payload.number === Number(row.number) &&
      !("taskKey" in payload)
      ? []
      : [`notification ${row.id}: ${JSON.stringify(payload)}`]
  })
  if (keyed.length === 0) problems.push("the fixture holds no task notification named by key")
  if (problems.length > 0) throw new Error(`stored notifications:\n  ${problems.join("\n  ")}`)
  return keyed.length
}

interface Resolved {
  readonly href?: string
  readonly ref?: string
  readonly restricted?: boolean
}

interface Target {
  readonly id: string
  readonly type: string
  readonly project_id: string | null
  readonly slug: string | null
  readonly number: number | null
}

/**
 * Every stored link and mention to a task, doc or project opens, for the owner, the item it was
 * stored for: its page is at the project's slug, the slug leads to that project, and a task's
 * number there is that task. Tasks show as `engineering#34`.
 */
export const checkLinksOpen = async (owner: Session, url: string) => {
  const targets = await withSql(
    url,
    (sql) => sql<Target[]>`
      select distinct t.id, t.type, p.id as project_id, p.slug, tk.number
      from "references" r
      join entities t on t.id = r.target_id and t.deleted_at is null
      left join projects p on p.id = coalesce(t.project_id, case when t.type = 'project' then t.id end)
      left join tasks tk on tk.id = t.id
      where t.type in ('task', 'doc', 'project')`,
  )
  const shown = await owner.call<Record<string, Resolved>>("POST", "/api/entities/resolve", {
    ids: targets.map((target) => target.id),
  })
  const addresses = new Map<string, string>()
  const projectAt = async (slug: string) => {
    const known = addresses.get(slug)
    if (known !== undefined) return known
    const found = await owner.call<{ projectId: string }>("GET", `/api/projects/at/${slug}`)
    addresses.set(slug, found.projectId)
    return found.projectId
  }
  const problems: Array<string> = []
  for (const target of targets) {
    const entry = shown[target.id]
    const at = `${target.type} ${target.id}`
    if (entry === undefined || entry.restricted === true) {
      problems.push(`${at}: not shown to the owner`)
      continue
    }
    if (target.slug === null) {
      if (target.type === "task" || target.type === "project") problems.push(`${at}: no project`)
      continue
    }
    if ((await projectAt(target.slug)) !== target.project_id) {
      problems.push(`${at}: /p/${target.slug} leads elsewhere`)
    }
    const expected =
      target.type === "task"
        ? `/p/${target.slug}/t/${target.number}`
        : target.type === "doc"
          ? `/p/${target.slug}/docs/${target.id}`
          : `/p/${target.slug}`
    if (entry.href !== expected) problems.push(`${at}: opens ${entry.href}, not ${expected}`)
    if (target.type === "task") {
      if (entry.ref !== taskRef(target.slug, target.number!)) {
        problems.push(`${at}: shown as ${entry.ref}`)
      }
      const task = await owner.call<{ id: string }>(
        "GET",
        `/api/projects/${target.project_id}/tasks/by-number/${target.number}`,
      )
      if (task.id !== target.id) problems.push(`${at}: ${entry.ref} is ${task.id}`)
    }
  }
  if (!targets.some((target) => target.type === "task")) {
    problems.push("the fixture links to no task")
  }
  if (problems.length > 0) throw new Error(`links and mentions:\n  ${problems.join("\n  ")}`)
  return targets.length
}

interface Inboxed {
  readonly payload: Readonly<Record<string, unknown>>
}

/** Task refs in `session`'s inbox, open and archived, by project id. */
const inboxRefs = async (session: Session) => {
  const listed = [
    ...(await session.call<ReadonlyArray<Inboxed>>("GET", "/api/notifications")),
    ...(await session.call<ReadonlyArray<Inboxed>>("GET", "/api/notifications?archived=true")),
  ]
  return listed.flatMap((item) =>
    typeof item.payload.projectId === "string" && typeof item.payload.number === "number"
      ? [{ projectId: item.payload.projectId, number: item.payload.number, ref: item.payload.ref }]
      : [],
  )
}

/**
 * Task notifications show the task by its project's current name, for each person, and follow a
 * rename. The renamed project gets its name back after.
 */
export const checkNotificationNames = async (
  sessions: ReadonlyArray<Session>,
  owner: Session,
  url: string,
) => {
  const slugs = async () =>
    new Map(
      (
        await withSql(
          url,
          (sql) => sql<{ id: string; slug: string }[]>`select id, slug from projects`,
        )
      ).map((row) => [row.id, row.slug]),
    )
  const problems: Array<string> = []
  const check = async (session: Session, current: Map<string, string>) => {
    const refs = await inboxRefs(session)
    for (const item of refs) {
      const expected = taskRef(current.get(item.projectId)!, item.number)
      if (item.ref !== expected) problems.push(`${session.email}: ${item.ref} for ${expected}`)
    }
    return refs
  }
  const current = await slugs()
  let named = 0
  for (const session of sessions) named += (await check(session, current)).length
  if (named === 0) problems.push("nobody's inbox names a task")
  const ownersRefs = await inboxRefs(owner)
  const renamed = ownersRefs[0]?.projectId
  if (renamed === undefined) throw new Error("the owner's inbox names no task")
  const project = await owner.call<{ name: string }>("GET", `/api/projects/${renamed}`)
  await owner.call("PATCH", `/api/projects/${renamed}`, { name: `${project.name} Renamed` })
  const after = await slugs()
  if (after.get(renamed) === current.get(renamed)) problems.push("a rename kept the slug")
  await check(owner, after)
  await owner.call("PATCH", `/api/projects/${renamed}`, { name: project.name })
  if (problems.length > 0) throw new Error(`notification names:\n  ${problems.join("\n  ")}`)
  return named
}
