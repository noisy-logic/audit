/**
 * `bun scripts/upgrade-fixture/generate.ts`: rebuilds the v2.1.0 upgrade fixture. It checks out
 * the `v2.1.0` tag into a temporary worktree, runs that release's server against a throwaway
 * database, fills it through the release's own HTTP API with every kind of data later versions
 * move or convert, reads what each person sees (`expected.json`), and keeps the release's own
 * `audit backup` of it in `scripts/upgrade-fixture/v2.1.0/`. `bun run test:upgrade` restores that
 * backup with this build and compares; see docs/operations/restore-drill.md.
 *
 * Only clocks are nudged outside the API: the hourly and daily reminder jobs are queued at once,
 * and one doc's last verification is moved back, so the time-driven notifications exist; the
 * expiry of the saved reset links, trusted device and session is moved to 2099, so later runs meet
 * them still valid. The sign-in credentials a browser would keep go to `auth.json`.
 */
import { $, SQL } from "bun"
import { cp, readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { crc32 } from "node:zlib"
import {
  appEnv,
  createDatabase,
  databaseName,
  databaseUrl,
  dropDatabase,
  freePort,
  removeDir,
  root,
  runCli,
  startServer,
  step,
  tempDir,
  type RunningServer,
} from "../ops-lib.ts"
import {
  type Expected,
  type Item,
  type ItemType,
  PASSWORD,
  type Person,
  readCounts,
  readSnapshot,
} from "./assertions.ts"
import { SoftPasskey } from "../../packages/testkit/src/webauthn.ts"
import { type AuthFixture, totpCode, totpSecretOf } from "./auth.ts"
import { Session } from "./client.ts"
import {
  MOCK_API_KEY,
  MOCK_CHAT_MODEL,
  MOCK_DIMENSIONS,
  MOCK_EMBEDDING_MODEL,
  startMockOpenAi,
} from "./mock-openai.ts"

const VERSION = "v2.1.0"
const fixtureDir = join(import.meta.dir, VERSION)
const SPACE = "018f0000-0000-7000-8000-000000000001"
const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Far-future dates: no reminder or due-date job fires on them while a test runs. */
const FUTURE = "2099-01-05"

const PEOPLE: ReadonlyArray<Person & { readonly name: string }> = [
  { key: "owner", name: "Olivia Owner", email: "owner@fixture.test", role: "owner", active: true },
  { key: "admin", name: "Adam Admin", email: "admin@fixture.test", role: "admin", active: true },
  { key: "mia", name: "Mia Member", email: "mia@fixture.test", role: "member", active: true },
  { key: "noah", name: "Noah Member", email: "noah@fixture.test", role: "member", active: true },
  { key: "rita", name: "Rita Member", email: "rita@fixture.test", role: "member", active: true },
  { key: "gail", name: "Gail Guest", email: "guest@fixture.test", role: "guest", active: true },
  { key: "dan", name: "Dan Former", email: "dan@fixture.test", role: "member", active: false },
]

/**
 * People who hold sign-in credentials, outside the visibility snapshot. Each signs in from an
 * address of their own (`TRUST_PROXY=true`), so v2.1.0's per-address limits on second steps
 * never mix them up, and the upgrade test can present a browser from the same network.
 */
const AUTH_PEOPLE = [
  { name: "Tara Totp", email: "tara@fixture.test", address: "10.21.0.7" },
  { name: "Pia Passkey", email: "pia@fixture.test", address: "10.22.0.7" },
  { name: "Trey Trusted", email: "trey@fixture.test", address: "10.23.0.7" },
  { name: "Rex Reset", email: "rex@fixture.test", address: "10.24.0.7" },
  { name: "Sid Session", email: "sid@fixture.test", address: "10.25.0.7" },
] as const

/** v2.1.0's own enrolment: a TOTP secret and ten backup codes. */
const enrolTotp = async (session: Session) => {
  const enabled = await session.call<{ totpURI: string; backupCodes: ReadonlyArray<string> }>(
    "POST",
    "/api/auth/two-factor/enable",
    { password: PASSWORD },
  )
  const secret = totpSecretOf(enabled.totpURI)
  await session.call("POST", "/api/auth/two-factor/verify-totp", { code: await totpCode(secret) })
  return { secret, backupCodes: enabled.backupCodes }
}

/** Every notification kind v2.1.0 writes; the fixture holds at least one of each. */
const NOTIFICATION_KINDS = [
  "task_due_soon",
  "task_overdue",
  "task_assigned",
  "mention",
  "doc_review_due",
  "direct_message",
  "thread_reply",
  "task_unassigned",
  "task_changed",
  "comment_added",
  "invite_accepted",
  "event_invited",
  "event_changed",
  "event_reminder",
  "ai_proposal",
]

/** A 1×1 PNG, for attachments. */
const PIXEL = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
)

/** A zip of stored (uncompressed) entries; a path ending in `/` is a directory entry. */
const storedZip = (entries: Readonly<Record<string, string | Uint8Array>>) => {
  const parts: Array<Buffer> = []
  const central: Array<Buffer> = []
  let offset = 0
  for (const [path, content] of Object.entries(entries)) {
    const name = Buffer.from(path, "utf8")
    const data = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content)
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(0x0800, 8)
    header.writeUInt32LE(crc, 16)
    header.writeUInt32LE(data.length, 20)
    header.writeUInt32LE(data.length, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt32LE(offset, 42)
    parts.push(local, name, data)
    central.push(header, name)
    offset += local.length + name.length + data.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(central.length / 2, 8)
  end.writeUInt16LE(central.length / 2, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, end])
}

/** A ProseMirror body: text, with an optional mention of a person at the end. */
const body = (text: string, mention?: { readonly id: string; readonly label: string }) => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text },
        ...(mention === undefined
          ? []
          : [{ type: "mention", attrs: { id: mention.id, type: "user", label: mention.label } }]),
      ],
    },
  ],
})

interface Created {
  readonly id: string
  readonly version?: number
}
interface Board {
  readonly id: string
  readonly columns: ReadonlyArray<{ readonly id: string; readonly category: string }>
}
interface Project extends Created {
  readonly key: string
}

const items: Array<Item> = []
const item = <T extends Created>(key: string, type: ItemType, created: T): T => {
  items.push({ key, type, id: created.id })
  return created
}

/** Polls `pending` until it answers `null`; on timeout, fails with its last answer. */
const until = async (pending: () => Promise<string | null>, seconds: number) => {
  const deadline = Date.now() + seconds * 1000
  for (let waiting = await pending(); waiting !== null; waiting = await pending()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${waiting}`)
    await Bun.sleep(500)
  }
}

// First: it may wait for another run on this machine, and nothing exists yet to clean up.
const mock = await startMockOpenAi()
const checkout = await tempDir("fixture-checkout")
const dataDir = await tempDir("fixture-data")
const backups = await tempDir("fixture-backups")
const database = databaseName("fixture")
const url = databaseUrl(database)
const port = freePort()
const origin = `http://127.0.0.1:${port}`
const env = {
  ...appEnv({ database: url, dataDir, backupDir: backups, port }),
  AI_ALLOW_PRIVATE_BASE_URL: "true",
  AUTH_SIGNIN_PER_IP_PER_MINUTE: "1000",
  TRUST_PROXY: "true",
}
let server: RunningServer | undefined
let failed = false

/** Queues a job of the release by name, as its cron would, through the release's pg-boss. */
const queueJob = (name: string) =>
  $`bun -e ${`import { PgBoss } from "pg-boss"
const boss = new PgBoss(process.env.DATABASE_URL)
await boss.start()
await boss.send(${JSON.stringify(name)}, {})
await boss.stop({ graceful: false })`}`
    .cwd(join(checkout, "packages/infrastructure"))
    .env(env)
    .quiet()

/**
 * The jobs due within two minutes that are waiting or running (embedding syncs, debounced by a
 * minute, deliveries, imports), or `null` when there are none. Reminder jobs of far-future
 * events stay queued.
 */
const pendingJobs = async (sql: SQL) => {
  const rows = await sql<{ name: string; state: string; output: string | null }[]>`
    select name, state, left(output::text, 300) as output from pgboss.job
    where state in ('created', 'retry', 'active') and start_after <= now() + interval '2 minutes'
  `
  return rows.length === 0
    ? null
    : rows.map((row) => `${row.name} (${row.state}) ${row.output ?? ""}`).join("; ")
}

try {
  step(`check out ${VERSION}`)
  await rm(checkout, { recursive: true, force: true })
  await $`git -C ${root} worktree add --detach ${checkout} ${VERSION}`.quiet()
  await $`bun install --frozen-lockfile`.cwd(checkout).quiet()

  step(`migrate a fresh database with ${VERSION}`)
  await createDatabase(database)
  await runCli(["migrate"], env, checkout)
  const ownerOut = await runCli(
    [
      "create-owner",
      "--email",
      "owner@fixture.test",
      "--name",
      "Olivia Owner",
      "--workspace",
      "Fixture",
    ],
    env,
    checkout,
  )
  const resetToken = new URL(ownerOut.match(/https?:\/\/\S+/)?.[0] ?? "").searchParams.get("token")
  if (resetToken === null) throw new Error("create-owner printed no link")
  server = await startServer(env, origin, checkout)
  const sql = new SQL(url)

  step("people, teams and roles")
  const reset = await fetch(`${origin}/api/auth/reset-password`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ token: resetToken, newPassword: PASSWORD }),
  })
  if (!reset.ok) throw new Error(`setting the owner's password answered ${reset.status}`)
  const owner = new Session(origin, "owner@fixture.test")
  if ((await owner.signIn(PASSWORD)) !== 200) throw new Error("the owner cannot sign in")
  // `invite_accepted` is opt-in.
  await owner.call("PUT", "/api/notifications/prefs", {
    kind: "invite_accepted",
    channel: "in_app",
    enabled: true,
  })
  await owner.call("PATCH", "/api/admin/retention", {
    trailRetentionDays: 3650,
    softDeleteRetentionDays: 3650,
  })
  const apo = item(
    "project:Apollo",
    "project",
    await owner.call<Project>("POST", "/api/projects", { key: "APO", name: "Apollo" }),
  )
  const sessions = new Map<string, Session>([["owner", owner]])
  const ids = new Map<string, string>([
    ["owner", (await owner.call<{ userId: string }>("GET", "/api/me")).userId],
  ])
  for (const person of PEOPLE.slice(1)) {
    const invite = await owner.call<{ url: string }>("POST", "/api/invites", {
      email: person.email,
      role: person.role === "guest" ? "guest" : "member",
      ...(person.role === "guest"
        ? { projectGrants: [{ projectId: apo.id, role: "viewer" }] }
        : {}),
    })
    const session = new Session(origin, person.email)
    await session.call("POST", "/api/join", {
      token: new URL(invite.url).pathname.split("/").at(-1),
      name: person.name,
      password: PASSWORD,
    })
    if ((await session.signIn(PASSWORD)) !== 200) throw new Error(`${person.email} cannot sign in`)
    sessions.set(person.key, session)
    ids.set(person.key, (await session.call<{ userId: string }>("GET", "/api/me")).userId)
  }
  const as = (key: string) => {
    const session = sessions.get(key)
    if (session === undefined) throw new Error(`no session for ${key}`)
    return session
  }
  const id = (key: string) => {
    const value = ids.get(key)
    if (value === undefined) throw new Error(`no user ${key}`)
    return value
  }
  await owner.call("POST", "/api/invites", { email: "pending@fixture.test", role: "member" })
  await owner.call("POST", "/api/members/role", { userId: id("admin"), role: "admin" })
  const design = await owner.call<Created>("POST", "/api/teams", { name: "Design", slug: "design" })
  await owner.call("POST", "/api/teams/members", {
    teamId: design.id,
    userId: id("mia"),
    role: "lead",
  })
  await owner.call("POST", "/api/teams/members", {
    teamId: design.id,
    userId: id("noah"),
    role: "member",
  })

  step("projects, public, restricted and archived")
  const sec = item(
    "project:Secret",
    "project",
    await owner.call<Project>("POST", "/api/projects", {
      key: "SEC",
      name: "Secret",
      visibility: "restricted",
    }),
  )
  await owner.call("POST", `/api/projects/${sec.id}/access`, {
    principalType: "user",
    principalId: id("rita"),
    role: "editor",
  })
  await owner.call("POST", `/api/projects/${sec.id}/access`, {
    principalType: "team",
    principalId: design.id,
    role: "viewer",
  })
  const old = item(
    "project:Archive",
    "project",
    await owner.call<Project>("POST", "/api/projects", { key: "OLD", name: "Archive" }),
  )
  await owner.call("POST", `/api/projects/${old.id}/archive`)

  step("AI settings and a provider with a sealed key")
  const provider = await owner.call<Created>("POST", "/api/admin/ai/providers", {
    kind: "openai_compatible",
    name: "Mock provider",
    baseUrl: mock.baseUrl,
    apiKey: MOCK_API_KEY,
    chatModel: MOCK_CHAT_MODEL,
    embeddingModel: MOCK_EMBEDDING_MODEL,
    embeddingDimensions: MOCK_DIMENSIONS,
  })
  await owner.call("POST", `/api/admin/ai/providers/${provider.id}/test`)
  // Embeddings are switched on at the end, for a few items only: each vector is 3 KB.
  const aiSettings = (embeddingProviderId: string | null) => ({
    enabled: true,
    defaultProviderId: provider.id,
    embeddingProviderId,
    allowedRoles: ["owner", "admin", "member", "guest"],
    monthlyTokenBudget: null,
    conversationRetentionDays: 3650,
    features: {
      assistant: true,
      semantic_search: true,
      summaries: true,
      doc_upkeep: true,
      editor: true,
      chat: true,
      board: true,
      calendar: true,
    },
  })
  await owner.call("PATCH", "/api/admin/ai/settings", aiSettings(null))
  await as("mia").call("PATCH", "/api/ai/preferences", { autoApproveTools: ["link_entities"] })

  step("boards, tasks, labels, tags, links and comments")
  const [apoBoard] = await owner.call<ReadonlyArray<Board>>("GET", `/api/projects/${apo.id}/boards`)
  const [secBoard] = await owner.call<ReadonlyArray<Board>>("GET", `/api/projects/${sec.id}/boards`)
  if (apoBoard === undefined || secBoard === undefined) throw new Error("a project has no board")
  const column = (board: Board, category: string) => {
    const found = board.columns.find((candidate) => candidate.category === category)
    if (found === undefined) throw new Error(`no ${category} column`)
    return found.id
  }
  const label = await owner.call<Created>("POST", `/api/projects/${apo.id}/labels`, {
    name: "Design",
    color: "#7c3aed",
  })
  const landing = item(
    "task:landing",
    "task",
    await owner.call<Created>("POST", `/api/boards/${apoBoard.id}/tasks`, {
      title: "Design the landing page",
      columnId: column(apoBoard, "todo"),
      priority: "high",
      dueAt: new Date(Date.now() - 2 * DAY).toISOString(),
      assignees: [id("mia")],
      labels: [label.id],
      tags: ["frontend", "launch"],
      description: body("Hero, pricing and the sign-up form."),
    }),
  )
  const api = item(
    "task:api",
    "task",
    await owner.call<Created>("POST", `/api/boards/${apoBoard.id}/tasks`, {
      title: "Write the public API",
      columnId: column(apoBoard, "in_progress"),
      dueAt: new Date(Date.now() + 3 * HOUR).toISOString(),
      assignees: [id("noah")],
      tags: ["backend"],
    }),
  )
  const launch = item(
    "task:launch",
    "task",
    await owner.call<Created>("POST", `/api/boards/${apoBoard.id}/tasks`, {
      title: "Plan the launch",
      columnId: column(apoBoard, "backlog"),
      dueAt: `${FUTURE}T12:00:00Z`,
      assignees: [id("rita")],
    }),
  )
  item(
    "task:checklist",
    "task",
    await owner.call<Created>("POST", `/api/boards/${apoBoard.id}/tasks`, {
      title: "Write the launch checklist",
      columnId: column(apoBoard, "backlog"),
      parentId: launch.id,
    }),
  )
  const duplicate = await owner.call<Created>("POST", `/api/boards/${apoBoard.id}/tasks`, {
    title: "Landing page design",
    columnId: column(apoBoard, "backlog"),
  })
  await owner.call("POST", `/api/tasks/${landing.id}/links`, { targetId: api.id, kind: "blocks" })
  await owner.call("POST", `/api/tasks/${launch.id}/links`, {
    targetId: landing.id,
    kind: "relates",
  })
  await owner.call("POST", `/api/tasks/${duplicate.id}/links`, {
    targetId: landing.id,
    kind: "duplicates",
  })
  // Rita is assigned, then unassigned; Mia renames a task the owner watches; Noah comments.
  const launchCard = await owner.call<Created>("PATCH", `/api/tasks/${launch.id}`, {
    assignees: [],
  })
  await owner.call("PATCH", `/api/tasks/${launch.id}`, {
    assignees: [id("rita")],
    version: launchCard.version,
  })
  await as("mia").call("PATCH", `/api/tasks/${landing.id}`, { title: "Design the landing page v2" })
  await as("noah").call("POST", `/api/tasks/${landing.id}/comments`, {
    body: body("Ready for review, ", { id: id("mia"), label: "Mia Member" }),
  })
  await as("dan").call("POST", `/api/tasks/${landing.id}/comments`, {
    body: body("Left some notes on the hero."),
  })
  item(
    "task:secret",
    "task",
    await as("rita").call<Created>("POST", `/api/boards/${secBoard.id}/tasks`, {
      title: "Negotiate the acquisition",
      columnId: column(secBoard, "todo"),
      assignees: [id("rita")],
      tags: ["confidential"],
    }),
  )
  await owner.call("POST", `/api/projects/${apo.id}/saved-filters`, {
    name: "My design work",
    filter: { labelId: label.id },
  })

  step("docs: nesting, order, restriction, grants, versions, comments, aliases, properties")
  const doc = (parentId: string, title: string, markdown: string, as_ = owner) =>
    as_.call<Created>("POST", "/api/docs/import", { parentId, title, markdown })
  const handbook = item(
    "doc:Handbook",
    "doc",
    await doc(SPACE, "Handbook", "# Handbook\n\nHow we work. Start with the onboarding guide."),
  )
  const firstWeekParent = item(
    "doc:Onboarding",
    "doc",
    await doc(handbook.id, "Onboarding", "Welcome aboard. Back to [[Handbook]]."),
  )
  item(
    "doc:First week",
    "doc",
    await doc(
      firstWeekParent.id,
      "First week",
      "## Day one\n\nMeet the team and read [[Onboarding]].\n\n## Day two\n\nShip something small.",
    ),
  )
  const policies = item(
    "doc:Policies",
    "doc",
    await doc(handbook.id, "Policies", "Confidential policies. #policy"),
  )
  await owner.call("POST", `/api/docs/${policies.id}/restricted`, { restricted: true })
  await owner.call("POST", `/api/docs/${policies.id}/access`, {
    principalType: "user",
    principalId: id("noah"),
    role: "viewer",
  })
  await owner.call("POST", `/api/docs/${policies.id}/access`, {
    principalType: "team",
    principalId: design.id,
    role: "editor",
  })
  const guestNotes = item(
    "doc:Guest notes",
    "doc",
    await doc(SPACE, "Guest notes", "Shared with guests only."),
  )
  await owner.call("POST", `/api/docs/${guestNotes.id}/restricted`, { restricted: true })
  await owner.call("POST", `/api/docs/${guestNotes.id}/access`, {
    principalType: "role",
    principalId: "guest",
    role: "viewer",
  })
  // Order: created Alpha, Beta, Gamma; Gamma then moved first.
  item("doc:Alpha", "doc", await doc(apo.id, "Alpha", "First by creation."))
  item("doc:Beta", "doc", await doc(apo.id, "Beta", "Second by creation."))
  const gamma = item("doc:Gamma", "doc", await doc(apo.id, "Gamma", "Moved before Alpha."))
  await owner.call("POST", `/api/docs/${gamma.id}/move`, { parentId: apo.id, afterId: null })

  step("calendars: recurrence, overrides, attendees, reminders, iCal")
  const calendars = await owner.call<ReadonlyArray<Created & { projectId: string | null }>>(
    "GET",
    "/api/calendars",
  )
  const apoCalendar = calendars.find((calendar) => calendar.projectId === apo.id)
  const secCalendar = calendars.find((calendar) => calendar.projectId === sec.id)
  if (apoCalendar === undefined || secCalendar === undefined) throw new Error("no project calendar")
  item("calendar:Apollo", "calendar", apoCalendar)
  const teamCalendar = item(
    "calendar:Design",
    "calendar",
    await owner.call<Created>("POST", "/api/calendars", {
      name: "Design",
      color: "#0ea5e9",
      teamId: design.id,
    }),
  )
  const event = async (calendarId: string, fields: Record<string, unknown>, as_ = owner) => {
    const created = await as_.call<{ eventId: string; version: number }>(
      "POST",
      `/api/calendars/${calendarId}/events`,
      {
        calendarId,
        allDay: false,
        timezone: "UTC",
        rrule: null,
        location: "",
        description: null,
        attendees: [],
        reminders: [],
        ...fields,
      },
    )
    return { id: created.eventId, version: created.version }
  }
  const weekly = item(
    "event:Weekly sync",
    "event",
    await event(apoCalendar.id, {
      title: "Weekly sync",
      startsAt: `${FUTURE}T15:00:00Z`,
      endsAt: `${FUTURE}T15:30:00Z`,
      rrule: "FREQ=WEEKLY;COUNT=6",
      location: "Room 4",
      description: body("Status round."),
      attendees: [
        { principalType: "user", principalId: id("mia") },
        { principalType: "team", principalId: design.id },
      ],
      reminders: [15, 60],
    }),
  )
  // The second occurrence moves an hour later and gets its own title.
  await owner.call("PATCH", `/api/events/${weekly.id}`, {
    scope: "this",
    version: weekly.version,
    occurrenceStart: "2099-01-12T15:00:00.000Z",
    title: "Weekly sync (moved)",
    startsAt: "2099-01-12T16:00:00Z",
    endsAt: "2099-01-12T16:30:00Z",
  })
  await as("mia").call("POST", `/api/events/${weekly.id}/rsvp`, { response: "accepted" })
  // Starts in a minute with a one-minute reminder: the reminder fires while the fixture is built.
  const soon = new Date(Math.ceil((Date.now() + 2 * 60_000) / 60_000) * 60_000)
  const review = item(
    "event:Launch review",
    "event",
    await event(apoCalendar.id, {
      title: "Launch review",
      startsAt: soon.toISOString(),
      endsAt: new Date(soon.getTime() + 30 * 60_000).toISOString(),
      attendees: [{ principalType: "user", principalId: id("noah") }],
      reminders: [1],
    }),
  )
  await owner.call("PATCH", `/api/events/${review.id}`, {
    scope: "all",
    version: review.version,
    location: "Main hall",
  })
  item(
    "event:Kickoff",
    "event",
    await event(
      teamCalendar.id,
      {
        title: "Design kickoff",
        startsAt: new Date(Date.now() - 5 * DAY).toISOString(),
        endsAt: new Date(Date.now() - 5 * DAY + HOUR).toISOString(),
      },
      as("mia"),
    ),
  )
  const boardMeeting = item(
    "event:Board meeting",
    "event",
    await event(secCalendar.id, {
      title: "Board meeting",
      startsAt: `${FUTURE}T09:00:00Z`,
      endsAt: `${FUTURE}T10:00:00Z`,
      attendees: [{ principalType: "user", principalId: id("rita") }],
    }),
  )
  await owner.call("POST", "/api/me/ical-feed")

  step("a doc with links of every kind, an attachment and an alias")
  const spec = item(
    "doc:Apollo spec",
    "doc",
    await doc(
      apo.id,
      "Apollo spec",
      [
        "# Apollo spec",
        "",
        "Read [[Onboarding]] first, then [[First week#Day two]].",
        "",
        // The comment after a link names its target exactly, as the editor writes event links.
        `Discussed at [[Weekly sync]]<!--audit:event:${weekly.id}--> and [[Launch review]]<!--audit:event:${review.id}-->; tracked in [[APO-1]]; open question in [[Missing page]].`,
        "",
        "![[First week]]",
        "",
        "## Scope",
        "",
        "The landing page and the API. #launch",
      ].join("\n"),
    ),
  )
  await owner.call("POST", `/api/docs/${spec.id}/aliases`, { aliases: ["Spec", "Apollo plan"] })
  await owner.call("POST", `/api/docs/${spec.id}/properties`, {
    properties: {
      status: { type: "text", value: "draft" },
      budget: { type: "number", value: 12000 },
      due: { type: "date", value: "2027-02-01" },
      approved: { type: "checkbox", value: false },
    },
  })
  await owner.call("POST", `/api/docs/${spec.id}/versions`, { label: "First draft" })
  await owner.upload(`/api/files?parentId=${spec.id}`, "diagram.png", PIXEL, "image/png")
  item(
    "doc:Uses the alias",
    "doc",
    await doc(apo.id, "Uses the alias", "See [[Spec]] for the plan.", as("mia")),
  )
  const comment = await as("mia").call<Created>("POST", `/api/docs/${spec.id}/comments`, {
    body: body("Is the budget final?"),
    anchor: null,
  })
  await owner.call("POST", `/api/docs/${spec.id}/comments`, {
    body: body("Not yet."),
    anchor: null,
    parentCommentId: comment.id,
  })
  await owner.call("PATCH", `/api/doc-comments/${comment.id}`, { resolved: true })
  await owner.call("POST", `/api/events/${weekly.id}/links`, { kind: "doc", targetId: spec.id })
  await owner.call("POST", `/api/events/${review.id}/links`, { kind: "task", targetId: landing.id })
  // Reviewed every day by Mia; its last verification is moved back so it is due now.
  await owner.call("POST", `/api/docs/${spec.id}/review`, {
    reviewEveryDays: 1,
    ownerUserId: id("mia"),
  })
  await sql`update docs set verified_at = now() - interval '3 days' where id = ${spec.id}`
  item(
    "doc:Secret plan",
    "doc",
    await doc(
      sec.id,
      "Secret plan",
      `Only for the deal team. See [[Board meeting]]<!--audit:event:${boardMeeting.id}-->.`,
      as("rita"),
    ),
  )

  step("daily notes, personal and project")
  const today = new Date().toISOString().slice(0, 10)
  item(
    "doc:daily owner",
    "doc",
    await owner.call<Created>("POST", "/api/docs/daily", { date: today }),
  )
  item(
    "doc:daily mia",
    "doc",
    await as("mia").call<Created>("POST", "/api/docs/daily", { date: today }),
  )
  await owner.call("POST", `/api/projects/${apo.id}/daily-notes`, { enabled: true })
  item(
    "doc:daily Apollo",
    "doc",
    await owner.call<Created>("POST", "/api/docs/daily", { date: today, projectId: apo.id }),
  )

  step("an Obsidian vault import with empty folders and an attachment")
  const vaultParent = item(
    "doc:Vault",
    "doc",
    await doc(SPACE, "Vault", "Imported notes live here."),
  )
  const started = await owner.upload<{ id: string }>(
    `/api/vault/import?parentId=${vaultParent.id}`,
    "Field notes.zip",
    storedZip({
      "Field notes/Home.md": "Start at [[Deep note]].\n\n![[pixel.png]]\n",
      "Field notes/Area/Topic/Deep note.md": "Three folders down. Back [[Home]]. #imported\n",
      "Field notes/Area/Empty/": "",
      "Field notes/assets/pixel.png": PIXEL,
    }),
    "application/zip",
  )
  await until(async () => {
    const state = await owner.call<{ status: string }>("GET", `/api/vault/imports/${started.id}`)
    if (state.status === "failed") throw new Error("the vault import failed")
    return state.status === "done" ? null : `the vault import (${state.status})`
  }, 120)
  const tree = await owner.call<ReadonlyArray<{ id: string; parentId: string; title: string }>>(
    "GET",
    "/api/docs/space",
  )
  // The tree is a flat list; walk down from the import's parent until nothing new is found.
  const inVault = new Set([vaultParent.id])
  for (let grew = true; grew;) {
    grew = false
    for (const node of tree) {
      if (inVault.has(node.id) || !inVault.has(node.parentId)) continue
      inVault.add(node.id)
      item(`doc:vault ${node.title}`, "doc", node)
      grew = true
    }
  }

  step("chat: public, private, DMs, threads, mentions, reactions, pins")
  const random = item(
    "channel:random",
    "channel",
    await owner.call<Created>("POST", "/api/chat/channels", { name: "random", kind: "public" }),
  )
  for (const key of ["mia", "noah", "dan", "admin"]) {
    await as(key).call("POST", `/api/chat/channels/${random.id}/join`)
  }
  const leads = item(
    "channel:leads",
    "channel",
    await owner.call<Created>("POST", "/api/chat/channels", {
      name: "leads",
      kind: "private",
      topic: "Leads only",
    }),
  )
  await owner.call("POST", `/api/chat/channels/${leads.id}/members`, {
    userIds: [id("admin"), id("mia")],
  })
  const hello = await owner.call<Created>("POST", `/api/chat/channels/${random.id}/messages`, {
    body: body("Welcome to random, ", { id: id("mia"), label: "Mia Member" }),
  })
  await as("mia").call("POST", `/api/chat/channels/${random.id}/messages`, {
    body: body("Thanks! Glad to be here."),
    threadRootId: hello.id,
  })
  await as("dan").call("POST", `/api/chat/channels/${random.id}/messages`, {
    body: body("My last week, see you around."),
  })
  await as("noah").call("POST", `/api/chat/messages/${hello.id}/reactions`, { emoji: "🎉" })
  await owner.call("POST", `/api/chat/messages/${hello.id}/pin`)
  await as("mia").call("POST", `/api/chat/messages/${hello.id}/save`)
  const ask = await as("admin").call<Created>("POST", `/api/chat/channels/${leads.id}/messages`, {
    body: body("Budget review on Friday."),
  })
  await owner.call("POST", `/api/chat/messages/${ask.id}/task`, {
    boardId: apoBoard.id,
    title: "Prepare the budget review",
  })
  const dm = item(
    "channel:dm owner-mia",
    "channel",
    await owner.call<Created>("POST", "/api/chat/dms", { userIds: [id("mia")] }),
  )
  await owner.call("POST", `/api/chat/channels/${dm.id}/messages`, {
    body: body("Can you look at the spec?"),
  })
  const group = item(
    "channel:dm group",
    "channel",
    await owner.call<Created>("POST", "/api/chat/dms", { userIds: [id("mia"), id("noah")] }),
  )
  await as("noah").call("POST", `/api/chat/channels/${group.id}/messages`, {
    body: body("Lunch at noon?"),
  })

  step("the assistant: conversations, a pending and an approved proposal")
  const ask1 = await owner.call<Created>("POST", "/api/ai/conversations", {
    title: "Launch planning",
    contextEntityId: apo.id,
  })
  // A proposal on a task notifies its author; one on a column (create_task) names no item.
  mock.script({
    tool: "update_task",
    arguments: { taskId: launch.id, title: "Plan the launch party" },
  })
  await owner.call("POST", `/api/ai/conversations/${ask1.id}/messages`, {
    text: "Rename the launch task",
  })
  const ask2 = await as("mia").call<Created>("POST", "/api/ai/conversations", {
    title: "Design follow-ups",
  })
  mock.script({
    tool: "create_task",
    arguments: { columnId: column(apoBoard, "todo"), title: "Collect design feedback" },
  })
  await as("mia").call("POST", `/api/ai/conversations/${ask2.id}/messages`, {
    text: "Create a task to collect design feedback",
  })
  mock.script(null)
  const proposals = await as("mia").call<ReadonlyArray<{ id: string; status: string }>>(
    "GET",
    "/api/ai/proposals",
  )
  const pending = proposals.find((proposal) => proposal.status === "pending")
  if (pending === undefined) throw new Error("the assistant made no proposal")
  await as("mia").call("POST", `/api/ai/proposals/${pending.id}/approve`)

  step("embeddings for a few docs")
  await until(() => pendingJobs(sql), 180)
  await owner.call("PATCH", "/api/admin/ai/settings", aiSettings(provider.id))
  for (const embedded of [handbook, spec]) {
    await owner.call("POST", `/api/docs/${embedded.id}/icon`, { icon: "📘" })
  }

  step("notification preferences, then the time-driven notifications")
  await as("mia").call("PUT", "/api/notifications/prefs", {
    kind: "mention",
    channel: "email",
    enabled: false,
  })
  await as("noah").call("PUT", "/api/notifications/prefs", {
    kind: "task_changed",
    channel: "in_app",
    enabled: false,
  })
  await as("mia").call("PUT", "/api/notifications/quiet-hours", {
    quietStart: "22:00",
    quietEnd: "07:00",
  })
  for (const job of ["tasks.due_soon", "tasks.overdue", "docs.freshness"]) await queueJob(job)
  await until(async () => {
    const kinds = (await sql<{ kind: string }[]>`select distinct kind from notifications`).map(
      (row) => row.kind,
    )
    const missing = NOTIFICATION_KINDS.filter((kind) => !kinds.includes(kind))
    return missing.length === 0 ? null : `notifications of kind ${missing.join(", ")}`
  }, 240)
  // The due-soon task is finished, so it never turns overdue in a later test run.
  await owner.call("POST", `/api/tasks/${api.id}/move`, {
    columnId: column(apoBoard, "done"),
    afterTaskId: null,
  })

  step("sign-in credentials: TOTP, backup codes, a passkey, a trusted device, a reset link")
  /** Joins a member outside the snapshot, signed in from a browser at `address`. */
  const joinAs = async (person: (typeof AUTH_PEOPLE)[number]) => {
    const invite = await owner.call<{ url: string }>("POST", "/api/invites", {
      email: person.email,
      role: "member",
    })
    const session = new Session(origin, person.email, person.address)
    await session.call("POST", "/api/join", {
      token: new URL(invite.url).pathname.split("/").at(-1),
      name: person.name,
      password: PASSWORD,
    })
    if ((await session.signIn(PASSWORD)) !== 200) throw new Error(`${person.email} cannot sign in`)
    const { userId } = await session.call<{ userId: string }>("GET", "/api/me")
    return { session, userId }
  }
  const registerPasskey = async (session: Session) => {
    const passkey = await SoftPasskey.create()
    const options = await session.call<{ challenge: string; rp: { id?: string } }>(
      "GET",
      "/api/auth/passkey/generate-register-options",
    )
    const response = await passkey.register(options, { origin })
    await session.call("POST", "/api/auth/passkey/verify-registration", { response })
    return passkey.save()
  }
  const resetLinkToken = async (userId: string) => {
    const link = await owner.call<{ url: string }>(
      "POST",
      `/api/members/${userId}/password-reset-link`,
    )
    const token = new URL(link.url).searchParams.get("token")
    if (token === null) throw new Error(`no token in ${link.url}`)
    return token
  }
  /** Password, then the second step in the same browser; the browser when it passed. */
  const secondStep = async (
    person: (typeof AUTH_PEOPLE)[number],
    path: string,
    payload: Record<string, unknown>,
  ) => {
    const browser = new Session(origin, person.email, person.address)
    const first = await browser.call<{ twoFactorRedirect?: boolean }>(
      "POST",
      "/api/auth/sign-in/email",
      { email: person.email, password: PASSWORD },
    )
    if (first.twoFactorRedirect !== true) throw new Error(`${person.email}: no second step`)
    await browser.call("POST", path, payload)
    return browser
  }
  const [tara, pia, trey, rex, sid] = AUTH_PEOPLE
  const totpPerson = await joinAs(tara)
  const totpEnrolment = await enrolTotp(totpPerson.session)
  const [usedBackupCode, ...backupCodes] = totpEnrolment.backupCodes
  if (usedBackupCode === undefined) throw new Error("v2.1.0 gave no backup codes")
  await secondStep(tara, "/api/auth/two-factor/verify-backup-code", { code: usedBackupCode })
  const passkeyPerson = await joinAs(pia)
  const passkeyKey = await registerPasskey(passkeyPerson.session)
  const trustedPerson = await joinAs(trey)
  const trustedEnrolment = await enrolTotp(trustedPerson.session)
  const trustedBrowser = await secondStep(trey, "/api/auth/two-factor/verify-totp", {
    code: await totpCode(trustedEnrolment.secret),
    trustDevice: true,
  })
  const trustCookie = trustedBrowser.cookieNamed("better-auth.trust_device")
  if (trustCookie === undefined) throw new Error("v2.1.0 set no trusted-device cookie")
  const resetPerson = await joinAs(rex)
  const pendingReset = await resetLinkToken(resetPerson.userId)
  const sessionPerson = await joinAs(sid)
  // Dan, about to be deactivated, holds every kind of credential too.
  const danEnrolment = await enrolTotp(as("dan"))
  const danKey = await registerPasskey(as("dan"))
  const danReset = await resetLinkToken(id("dan"))
  const danCookie = as("dan").cookies

  step("deactivate a member who left content behind")
  await owner.call("POST", `/api/members/${id("dan")}/deactivate`)
  await until(() => pendingJobs(sql), 180)

  step("read what everyone sees")
  const cutoff = new Date()
  const counts = await readCounts(url, cutoff)
  const empty = Object.entries(counts).filter(([, n]) => n === 0)
  if (empty.length > 0)
    throw new Error(`the fixture lacks ${empty.map(([kind]) => kind).join(", ")}`)
  const snapshot = await readSnapshot({
    origin,
    databaseUrl: url,
    people: PEOPLE,
    items,
    cutoff,
    counts,
  })
  // Expiry is the only thing time changes about these credentials: reset links last a day,
  // trusted devices 30 days, sessions as the workspace says. Moved far out, every later test run
  // meets them as v2.1.0 would have.
  await sql`
    update verification set expires_at = '2099-01-01'
    where identifier like 'trust-device-%' or value in (${resetPerson.userId}, ${id("dan")})
  `
  await sql`update session set expires_at = '2099-01-01' where user_id = ${sessionPerson.userId}`
  await sql.close()
  await server.stop()
  server = undefined

  step(`back up with ${VERSION}`)
  const output = await runCli(["backup"], env, checkout)
  const backup = output.match(/^Backup written to (.+?) \(/m)?.[1]
  if (backup === undefined) throw new Error("backup output did not name the backup directory")
  await rm(fixtureDir, { recursive: true, force: true })
  // A copy, not a rename: the temporary directory may sit on another file system.
  await cp(backup, fixtureDir, { recursive: true })
  const expected: Expected = {
    version: VERSION,
    cutoff: cutoff.toISOString(),
    people: PEOPLE.map(({ key, email, role, active }) => ({ key, email, role, active })),
    items,
    providerId: provider.id,
    ...snapshot,
  }
  const expectedFile = join(fixtureDir, "expected.json")
  await Bun.write(expectedFile, JSON.stringify(expected))
  const credentials: AuthFixture = {
    totp: { email: tara.email, secret: totpEnrolment.secret, usedBackupCode, backupCodes },
    passkey: { email: pia.email, key: passkeyKey },
    trusted: {
      email: trey.email,
      secret: trustedEnrolment.secret,
      address: trey.address,
      cookie: trustCookie,
    },
    reset: { email: rex.email, token: pendingReset },
    session: { email: sid.email, address: sid.address, cookie: sessionPerson.session.cookies },
    deactivated: {
      email: "dan@fixture.test",
      secret: danEnrolment.secret,
      backupCode: danEnrolment.backupCodes[0] ?? "",
      key: danKey,
      resetToken: danReset,
      // Dan's browser had no forwarded address: the server saw the loopback one.
      address: "127.0.0.1",
      cookie: danCookie,
    },
  }
  const credentialsFile = join(fixtureDir, "auth.json")
  await Bun.write(credentialsFile, JSON.stringify(credentials))
  await $`bunx --bun oxfmt ${expectedFile} ${credentialsFile}`.cwd(root).quiet()
  const size = (await readdir(fixtureDir)).reduce(
    (sum, name) => sum + Bun.file(join(fixtureDir, name)).size,
    0,
  )
  console.log(`Fixture written to ${fixtureDir} (${Math.round(size / 1024)} KiB).`)
} catch (error) {
  failed = true
  console.error(
    `Fixture generation FAILED: ${error instanceof Error ? error.stack : String(error)}`,
  )
} finally {
  await server?.stop()
  await mock.stop()
  await dropDatabase(database)
  await $`git -C ${root} worktree remove --force ${checkout}`.quiet().nothrow()
  for (const dir of [checkout, dataDir, backups]) await removeDir(dir)
}

process.exit(failed ? 1 : 0)
