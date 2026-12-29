/**
 * What an upgrade must keep, read the same way from the released version (when the fixture is
 * generated, saved as `expected.json`) and from this build (after `bun run test:upgrade` restored
 * and migrated the fixture). PRs that move or convert data extend this module: a count query that
 * follows a table to its new place, a probe for a new kind of item. Expected values never change
 * by hand; they are what v2.1.0 answered.
 *
 * Counts are read with SQL before anyone signs in, because reading through the API writes
 * sessions and audit entries. Everything else is read through the API as each person.
 */
import { SQL } from "bun"
import { Session } from "./client.ts"
import type { MockOpenAi } from "./mock-openai.ts"

/** Every fixture account signs in with this password. */
export const PASSWORD = "fixture password 2.1.0"

export interface Person {
  readonly key: string
  readonly email: string
  readonly role: "owner" | "admin" | "member" | "guest"
  /** A deactivated person must stay unable to sign in. */
  readonly active: boolean
}

export type ItemType = "doc" | "task" | "project" | "channel" | "event" | "calendar"

/** An item whose visibility, links and order are probed; `key` names it in the expectations. */
export interface Item {
  readonly key: string
  readonly type: ItemType
  readonly id: string
}

export interface Snapshot {
  readonly counts: Record<string, number>
  /** person → item → what that person is shown: a title, `"masked"`, or `"absent"`. */
  readonly resolved: Record<string, Record<string, string>>
  /** person → item → whether the item's own endpoint answers 2xx. */
  readonly opens: Record<string, Record<string, boolean>>
  /** person → list → the sorted names it shows (projects, channels, docs, events, calendars). */
  readonly lists: Record<string, Record<string, ReadonlyArray<string>>>
  /** Every reference as `type title -kind-> type title`, sorted; unresolved targets are `?title`. */
  readonly links: ReadonlyArray<string>
  /** item → the titles linking to it, as the owner sees them. */
  readonly backlinks: Record<string, ReadonlyArray<string>>
  /** parent title → its child docs' titles in tree order, as the owner sees them. */
  readonly order: Record<string, ReadonlyArray<string>>
}

export interface Expected extends Snapshot {
  readonly version: string
  /** Rows written after this instant (sign-ins, the restore) are not the fixture's. */
  readonly cutoff: string
  readonly people: ReadonlyArray<Person>
  readonly items: ReadonlyArray<Item>
  /** The AI provider whose sealed key must still open. */
  readonly providerId: string
}

/**
 * Folders that took the place of a doc with children, its note inside: the doc of the same title
 * and creation time the migration put in it. Empty on a release before folders, where `entities`
 * holds no folder, so the queries below read the same on both sides.
 */
const NOTED_FOLDERS = `select f.id as folder_id, n.id as note_id from entities f
  join entities n on n.parent_id = f.id and n.type = 'doc'
    and n.title = f.title and n.created_at = f.created_at
  where f.type = 'folder'`

/**
 * Every doc as the release before folders had it: a doc, a folder converted in place, or the note
 * standing for the folder that replaced it. `parent_type` is the type of what held the old doc.
 */
const OLD_DOCS = `with noted as (${NOTED_FOLDERS})
  select x.id, x.deleted_at, x.restricted, p.type as parent_type
  from entities x
  join entities p on p.id = case when x.id in (select note_id from noted)
    then (select f.parent_id from entities f where f.id = x.parent_id) else x.parent_id end
  where x.type in ('doc', 'folder') and x.id not in (select folder_id from noted)`

/**
 * One count per kind of data. Grouped queries return one row per group, named `kind:group`.
 * `$1` is the cutoff, for tables the server appends to while it runs.
 */
const COUNTS: ReadonlyArray<{ readonly kind: string; readonly sql: string }> = [
  { kind: "members", sql: "select role as g, count(*) as n from workspace_members group by role" },
  {
    kind: "deactivated",
    sql: "select count(*) as n from user_profiles where deactivated_at is not null",
  },
  { kind: "pending_invites", sql: "select count(*) as n from invites where use_count = 0" },
  { kind: "teams", sql: "select count(*) as n from teams" },
  { kind: "team_members", sql: "select role as g, count(*) as n from team_members group by role" },
  {
    kind: "projects",
    sql: "select visibility || '/' || status as g, count(*) as n from projects group by 1",
  },
  {
    // A doc's folder is counted as the doc it was: folders and notes follow their old doc.
    kind: "entities",
    sql: `select case when type = 'folder' then 'doc' else type end as g, count(*) as n
      from entities where deleted_at is null
        and id not in (select folder_id from (${NOTED_FOLDERS}) noted) group by 1`,
  },
  {
    // The folder that replaced a doc took its restriction; the note inside is open.
    kind: "restricted",
    sql: "select case when type = 'folder' then 'doc' else type end as g, count(*) as n from entities where restricted and deleted_at is null group by 1",
  },
  {
    kind: "grants",
    sql: "select principal_type || '/' || role as g, count(*) as n from access_entries group by 1",
  },
  { kind: "docs_with_content", sql: "select count(*) as n from docs where content_text <> ''" },
  {
    // Docs under a doc then, under a folder now.
    kind: "docs_nested",
    sql: `select count(*) as n from (${OLD_DOCS}) d where d.parent_type in ('doc', 'folder')`,
  },
  {
    kind: "docs_daily",
    sql: "select case when personal_owner_id is null then 'project' else 'personal' end as g, count(*) as n from docs where daily_date is not null group by 1",
  },
  {
    kind: "docs_with_aliases",
    sql: "select count(*) as n from docs where cardinality(aliases) > 0",
  },
  {
    kind: "docs_with_properties",
    sql: "select count(*) as n from docs where properties <> '{}'::jsonb",
  },
  {
    kind: "docs_under_review",
    sql: "select count(*) as n from docs where review_every_days is not null",
  },
  { kind: "doc_versions", sql: "select kind as g, count(*) as n from doc_versions group by kind" },
  {
    kind: "comments",
    sql: "select e.type as g, count(*) as n from comments c join entities e on e.id = c.target_id group by e.type",
  },
  { kind: "vault_imports", sql: "select status as g, count(*) as n from vault_imports group by 1" },
  { kind: "files", sql: "select count(*) as n from files" },
  { kind: "tasks_due", sql: "select count(*) as n from tasks where due_at is not null" },
  { kind: "tasks_done", sql: "select count(*) as n from tasks where completed_at is not null" },
  {
    kind: "subtasks",
    sql: "select count(*) as n from entities where type = 'task' and parent_id in (select id from tasks)",
  },
  { kind: "task_assignees", sql: "select count(*) as n from task_assignees" },
  { kind: "task_labels", sql: "select count(*) as n from task_labels" },
  { kind: "labels", sql: "select count(*) as n from labels" },
  { kind: "tags", sql: "select count(*) as n from tags" },
  { kind: "entity_tags", sql: "select count(*) as n from entity_tags" },
  { kind: "watchers", sql: "select count(*) as n from watchers" },
  { kind: "channels", sql: "select kind as g, count(*) as n from channels group by kind" },
  { kind: "channel_members", sql: "select count(*) as n from channel_members" },
  {
    kind: "messages",
    sql: "select case when thread_root_id is null then 'root' else 'reply' end as g, count(*) as n from messages group by 1",
  },
  { kind: "reactions", sql: "select count(*) as n from reactions" },
  { kind: "pins", sql: "select count(*) as n from pins" },
  { kind: "saved_messages", sql: "select count(*) as n from saved_messages" },
  { kind: "thread_followers", sql: "select count(*) as n from thread_followers" },
  { kind: "calendars", sql: "select count(*) as n from component_calendar.calendars" },
  {
    kind: "events",
    sql: "select case when recurrence_parent_id is not null then 'override' when rrule is not null then 'series' else 'single' end as g, count(*) as n from component_calendar.events group by 1",
  },
  {
    kind: "event_attendees",
    sql: "select principal_type as g, count(*) as n from component_calendar.event_attendees group by 1",
  },
  { kind: "event_reminders", sql: "select count(*) as n from component_calendar.event_reminders" },
  // The feed addresses, which moved from `user_profiles.ical_token_hash` with the calendar.
  { kind: "ical_tokens", sql: "select count(*) as n from component_calendar.feed_tokens" },
  { kind: "ai_settings", sql: "select count(*) as n from component_assistant.ai_settings" },
  { kind: "ai_providers", sql: "select count(*) as n from component_assistant.ai_providers" },
  {
    kind: "ai_conversations",
    sql: "select count(*) as n from component_assistant.ai_conversations",
  },
  { kind: "ai_messages", sql: "select count(*) as n from component_assistant.ai_messages" },
  { kind: "ai_proposals", sql: "select count(*) as n from component_assistant.ai_proposals" },
  {
    kind: "ai_user_preferences",
    sql: "select count(*) as n from component_assistant.ai_user_preferences",
  },
  {
    kind: "notifications",
    // A proposal's notification counts under v2.1.0's kind; the assistant's move renamed it.
    sql: "select case when kind = 'assistant:proposal' then 'ai_proposal' else kind end as g, count(*) as n from notifications where created_at <= $1 group by 1",
  },
  {
    kind: "notification_prefs",
    sql: "select kind || '/' || channel as g, count(*) as n from notification_prefs group by 1",
  },
  {
    kind: "quiet_hours",
    sql: "select count(*) as n from user_profiles where quiet_start is not null",
  },
  {
    kind: "references",
    sql: "select kind || case when target_id is null then '/unresolved' else '/resolved' end as g, count(*) as n from \"references\" group by 1",
  },
  { kind: "trail_events", sql: "select count(*) as n from trail_events where at <= $1" },
]

/** Reads every count of `COUNTS`; a grouped kind gives one entry per group. */
export const readCounts = async (databaseUrl: string, cutoff: Date) => {
  const sql = new SQL(databaseUrl)
  try {
    const counts: Record<string, number> = {}
    for (const { kind, sql: query } of COUNTS) {
      const rows = await sql.unsafe<{ g?: string; n: string | number }[]>(
        query,
        query.includes("$1") ? [cutoff.toISOString()] : [],
      )
      for (const row of rows) {
        counts[row.g === undefined ? kind : `${kind}:${row.g}`] = Number(row.n)
      }
    }
    return counts
  } finally {
    await sql.close()
  }
}

const readLinks = async (databaseUrl: string) => {
  const sql = new SQL(databaseUrl)
  try {
    const rows = await sql<{ line: string }[]>`
      select s.type || ' ' || s.title || ' -' || r.kind || '-> '
        || coalesce(t.type || ' ' || t.title, '?' || r.target_title) as line
      from "references" r
      join entities s on s.id = r.source_id
      left join entities t on t.id = r.target_id
    `
    return rows.map((row) => row.line).toSorted()
  } finally {
    await sql.close()
  }
}

const ok = (status: number) => status >= 200 && status <= 299

/** Where an item opens; a doc that became a folder opens as the folder. */
const openPaths: Partial<Record<ItemType, ReadonlyArray<(id: string) => string>>> = {
  doc: [(id) => `/api/docs/${id}`, (id) => `/api/folders/${id}`],
  task: [(id) => `/api/tasks/${id}`],
  project: [(id) => `/api/projects/${id}`],
  channel: [(id) => `/api/chat/channels/${id}`],
}

interface Named {
  readonly name?: string
  readonly title?: string
}

const names = (rows: unknown) =>
  (rows as ReadonlyArray<Named>).map((row) => row.name ?? row.title ?? "").toSorted()

interface DocNode {
  readonly id: string
  readonly parentId: string
  readonly title: string
  readonly position: string
}

/** A tree endpoint's answer: docs alone before folders, `{ folders, docs }` since. */
type TreeBody =
  | ReadonlyArray<DocNode>
  | { readonly folders: ReadonlyArray<DocNode>; readonly docs: ReadonlyArray<DocNode> }

/**
 * The tree as the release before folders shows it: a folder whose first item is a doc of its title
 * (the note the migration put there) is that doc, holding the folder's other items in its place;
 * any other folder is a doc of its title. Answers of a release before folders pass unchanged.
 */
const asDocs = (body: TreeBody): ReadonlyArray<DocNode> => {
  if (Array.isArray(body)) return body as ReadonlyArray<DocNode>
  const { folders, docs } = body as Exclude<TreeBody, ReadonlyArray<DocNode>>
  const folderIds = new Set(folders.map((folder) => folder.id))
  const first = new Map<string, DocNode>()
  for (const item of [...folders, ...docs].toSorted(byPosition)) {
    if (!first.has(item.parentId)) first.set(item.parentId, item)
  }
  const noteOf = new Map<string, DocNode>()
  for (const folder of folders) {
    const item = first.get(folder.id)
    if (item !== undefined && !folderIds.has(item.id) && item.title === folder.title) {
      noteOf.set(folder.id, item)
    }
  }
  const notes = new Map([...noteOf].map(([folderId, note]) => [note.id, folderId]))
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const stand = (id: string) => noteOf.get(id)?.id ?? id
  return [...folders, ...docs].flatMap((item): DocNode[] => {
    if (noteOf.has(item.id)) return []
    const folderId = notes.get(item.id)
    if (folderId === undefined) return [{ ...item, parentId: stand(item.parentId) }]
    const folder = byId.get(folderId)!
    return [{ ...item, parentId: stand(folder.parentId), position: folder.position }]
  })
}

/** Byte order, the `"C"` collation positions sort by; `localeCompare` would differ. */
const byPosition = (a: DocNode, b: DocNode) =>
  a.position < b.position
    ? -1
    : a.position > b.position
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0

interface CalendarEvent {
  readonly title: string
  readonly startsAt: string
}

/** Event windows around the fixture's dates: its generation month and its far-future series. */
const eventWindows = (cutoff: Date) => [
  [new Date(cutoff.getTime() - 40 * 86_400_000), new Date(cutoff.getTime() + 40 * 86_400_000)],
  [new Date("2099-01-01T00:00:00Z"), new Date("2099-03-01T00:00:00Z")],
]

const readPerson = async (
  session: Session,
  items: ReadonlyArray<Item>,
  cutoff: Date,
): Promise<{
  resolved: Record<string, string>
  opens: Record<string, boolean>
  lists: Record<string, ReadonlyArray<string>>
}> => {
  const shown = await session.call<
    Record<string, { readonly title?: string | null; readonly restricted?: boolean }>
  >("POST", "/api/entities/resolve", { ids: items.map((item) => item.id) })
  const resolved: Record<string, string> = {}
  const opens: Record<string, boolean> = {}
  for (const item of items) {
    const entry = shown[item.id]
    resolved[item.key] =
      entry === undefined ? "absent" : typeof entry.title === "string" ? entry.title : "masked"
    const paths = openPaths[item.type]
    if (paths === undefined) continue
    let opened = false
    for (const path of paths) {
      if (!opened) opened = ok((await session.send("GET", path(item.id))).status)
    }
    opens[item.key] = opened
  }
  const events: Array<string> = []
  for (const [from, to] of eventWindows(cutoff)) {
    const list = await session.call<ReadonlyArray<CalendarEvent>>(
      "GET",
      `/api/components/calendar/events?from=${from?.toISOString()}&to=${to?.toISOString()}`,
    )
    for (const event of list) events.push(`${event.title} @ ${event.startsAt}`)
  }
  const space = asDocs(await session.call<TreeBody>("GET", "/api/docs/space"))
  return {
    resolved,
    opens,
    lists: {
      projects: names(await session.call("GET", "/api/projects")),
      channels: names(await session.call("GET", "/api/chat/channels")),
      calendars: names(await session.call("GET", "/api/components/calendar/calendars")),
      spaceDocs: names(space),
      events: events.toSorted(),
    },
  }
}

/** Child titles per parent title, in position order (the tree endpoints may return any order). */
const readOrder = async (owner: Session, items: ReadonlyArray<Item>) => {
  const nodes = [...asDocs(await owner.call<TreeBody>("GET", "/api/docs/space"))]
  for (const project of items.filter((item) => item.type === "project")) {
    const tree = await owner.send("GET", `/api/projects/${project.id}/docs`)
    if (ok(tree.status)) nodes.push(...asDocs(tree.body as TreeBody))
  }
  const titles = new Map<string, string>(nodes.map((node) => [node.id, node.title]))
  for (const item of items) if (!titles.has(item.id)) titles.set(item.id, item.key)
  const order: Record<string, Array<string>> = {}
  for (const node of nodes.toSorted(byPosition)) {
    const parent = titles.get(node.parentId) ?? "(space)"
    order[parent] = [...(order[parent] ?? []), node.title]
  }
  return order
}

interface BacklinkGroup {
  readonly items: ReadonlyArray<{
    readonly sourceTitle: string
    readonly kinds: ReadonlyArray<string>
  }>
}

const readBacklinks = async (owner: Session, items: ReadonlyArray<Item>) => {
  const backlinks: Record<string, ReadonlyArray<string>> = {}
  for (const item of items) {
    const groups = await owner.call<ReadonlyArray<BacklinkGroup>>(
      "GET",
      `/api/entities/${item.id}/backlinks`,
    )
    const lines = groups.flatMap((group) =>
      group.items.map((entry) => `${entry.sourceTitle} (${entry.kinds.toSorted().join(",")})`),
    )
    if (lines.length > 0) backlinks[item.key] = lines.toSorted()
  }
  return backlinks
}

/** Signs everyone in; refuses when an active person cannot, or a deactivated one can. */
const signInEveryone = async (origin: string, people: ReadonlyArray<Person>) => {
  const sessions = new Map<string, Session>()
  // The deactivated person is refused by every way in (auth.ts checks them all).
  for (const person of people.filter((candidate) => candidate.active)) {
    const session = new Session(origin, person.email)
    const status = await session.signIn(PASSWORD)
    if (!ok(status)) throw new Error(`${person.email} cannot sign in (${status})`)
    sessions.set(person.key, session)
  }
  return sessions
}

/**
 * Reads everything but the counts through the API of the server at `origin`, signing in as each
 * active person; `counts` were read before, while nobody had signed in.
 */
export const readSnapshot = async (options: {
  readonly origin: string
  readonly databaseUrl: string
  readonly people: ReadonlyArray<Person>
  readonly items: ReadonlyArray<Item>
  readonly cutoff: Date
  readonly counts: Record<string, number>
}): Promise<Snapshot> => {
  const sessions = await signInEveryone(options.origin, options.people)
  const resolved: Record<string, Record<string, string>> = {}
  const opens: Record<string, Record<string, boolean>> = {}
  const lists: Record<string, Record<string, ReadonlyArray<string>>> = {}
  for (const [key, session] of sessions) {
    const person = await readPerson(session, options.items, options.cutoff)
    resolved[key] = person.resolved
    opens[key] = person.opens
    lists[key] = person.lists
  }
  const owner = sessions.get("owner")
  if (owner === undefined) throw new Error("the fixture has no owner")
  return {
    counts: options.counts,
    resolved,
    opens,
    lists,
    links: await readLinks(options.databaseUrl),
    backlinks: await readBacklinks(owner, options.items),
    order: await readOrder(owner, options.items),
  }
}

/** Every difference between two values, as `path: expected … actual …` lines. */
const differences = (path: string, expected: unknown, actual: unknown): Array<string> => {
  if (
    typeof expected === "object" &&
    expected !== null &&
    typeof actual === "object" &&
    actual !== null &&
    !Array.isArray(expected) &&
    !Array.isArray(actual)
  ) {
    const left = expected as Record<string, unknown>
    const right = actual as Record<string, unknown>
    return [...new Set([...Object.keys(left), ...Object.keys(right)])]
      .toSorted()
      .flatMap((key) => differences(`${path}.${key}`, left[key], right[key]))
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const missing = expected.filter((value) => !actual.includes(value))
    const extra = actual.filter((value) => !expected.includes(value))
    if (missing.length > 0 || extra.length > 0) {
      return [`${path}: missing ${JSON.stringify(missing)}, unexpected ${JSON.stringify(extra)}`]
    }
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      return [`${path}: order ${JSON.stringify(expected)} became ${JSON.stringify(actual)}`]
    }
    return []
  }
  return JSON.stringify(expected) === JSON.stringify(actual)
    ? []
    : [`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`]
}

/** Differences between what v2.1.0 answered and what this build answers. */
export const compareSnapshots = (expected: Snapshot, actual: Snapshot): Array<string> =>
  (["counts", "resolved", "opens", "lists", "links", "backlinks", "order"] as const).flatMap(
    (section) => differences(section, expected[section], actual[section]),
  )

/**
 * The provider's sealed key still opens: the provider test reaches the mock at the base URL the
 * release stored, and the mock answers only the key the release sealed.
 */
export const checkSealedKey = async (owner: Session, providerId: string, mock: MockOpenAi) => {
  const served = mock.served()
  const result = await owner.call<unknown>(
    "POST",
    `/api/components/assistant/admin/providers/${providerId}/test`,
  )
  if (mock.served() === served || mock.refused() > 0) {
    throw new Error(
      `the sealed AI key no longer opens (served ${mock.served() - served}, refused ${mock.refused()}): ${JSON.stringify(result)}`,
    )
  }
}

/** The audit chain verifies through the API as well as through `audit trail verify`. */
export const checkTrail = async (owner: Session) => {
  const result = await owner.call<{ readonly ok?: boolean }>("POST", "/api/trail/verify")
  if (result.ok !== true)
    throw new Error(`the audit chain does not verify: ${JSON.stringify(result)}`)
}

/** Every folder and doc under `rootId`, as `path/` for a folder and `path` for a doc, sorted. */
const treeUnder = async (databaseUrl: string, rootId: string) => {
  const sql = new SQL(databaseUrl)
  try {
    const rows = await sql<{ path: string }[]>`
      with recursive tree(id, type, path) as (
        select e.id, e.type, e.title from entities e
        where e.parent_id = ${rootId} and e.deleted_at is null and e.type in ('doc', 'folder')
        union all
        select e.id, e.type, t.path || '/' || e.title from entities e join tree t on e.parent_id = t.id
        where e.deleted_at is null and e.type in ('doc', 'folder'))
      select case when type = 'folder' then path || '/' else path end as path from tree`
    return rows.map((row) => row.path).toSorted()
  } finally {
    await sql.close()
  }
}

/**
 * The vault the fixture imported goes out as a lossless vault and comes back in as the same tree:
 * the same folders and notes under the same names.
 */
export const checkVaultRoundTrip = async (owner: Session, databaseUrl: string) => {
  const sql = new SQL(databaseUrl)
  const [row] = await sql<{ root: string | null }[]>`
    select root_folder_id as root from vault_imports where status = 'done' order by created_at limit 1`
  await sql.close()
  const root = row?.root
  if (root == null) throw new Error("the fixture's vault import has no root folder")
  const zip = await owner.bytes("POST", `/api/vault/export?rootId=${root}&mode=lossless`)
  const started = await owner.upload<{ readonly id: string }>(
    "/api/vault/import?parentId=018f0000-0000-7000-8000-000000000001",
    "Vault.zip",
    zip,
    "application/zip",
  )
  let done: { readonly status: string; readonly rootFolderId: string | null } | undefined
  for (let tries = 0; tries < 150; tries++) {
    await Bun.sleep(200)
    done = await owner.call("GET", `/api/vault/imports/${started.id}`)
    if (done?.status === "done" || done?.status === "failed") break
  }
  if (done?.status !== "done" || done.rootFolderId === null) {
    throw new Error(`the fixture's vault did not import back: ${JSON.stringify(done)}`)
  }
  const before = await treeUnder(databaseUrl, root)
  if (before.length === 0) throw new Error("the fixture's vault folder is empty")
  const after = await treeUnder(databaseUrl, done.rootFolderId)
  const problems = differences("vault", before, after)
  if (problems.length > 0) {
    throw new Error(`the fixture's vault did not round-trip:\n  ${problems.join("\n  ")}`)
  }
}
