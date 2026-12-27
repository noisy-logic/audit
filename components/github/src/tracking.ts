/**
 * Tasks that track GitHub issues and pull requests. A person adds an item their own GitHub
 * account sees; from then on the component acts on the task for them, through the delegation they
 * gave, with their rights at that moment:
 *
 * - When an item is closed or merged, the task moves to the project's chosen column (or the first
 *   done column), when every item is finished if the project says so; reopened, it moves back.
 * - The title and the assignees may follow the first item. Of a private item, only once its
 *   tracker agreed for that item, shown who can see the task: what their own token reads then
 *   reaches everyone who sees the task, its history, search and exports.
 * - Only changes of the item act, never differences: a person who moves the task after an item
 *   changed wins until the item changes again.
 * - Every look at an item uses the tracker's own token. When they lose the repository, the task,
 *   their GitHub account or their delegation, tracking pauses with that reason and resumes once
 *   it is back.
 *
 * Issues and pull requests that name a task's ref (`engineering#142`) are offered on the task as
 * suggestions; nothing is tracked unless a person adds it.
 */
import type {
  ColumnSummary,
  ComponentEvent,
  Person,
  ServerHost,
  SettingsScope,
  TaskSummary,
} from "@audit/component-sdk/server"
import { createHash } from "node:crypto"
import type { LocalizedText } from "@audit/component-sdk/manifest"
import { findTaskRefs, taskRef } from "@audit/component-sdk/refs"
import type { Accounts } from "./accounts.ts"
import type { Apps } from "./apps.ts"
import { type Credential, endpoints } from "./client.ts"
import { formatKey, isRepoName, parseAddress, type RepoName } from "./keys.ts"
import type { Policy } from "./policy.ts"
import { pathOf, type Repositories, type Repository, type RestRepository } from "./repositories.ts"
import { LINK } from "./events.ts"
import type { Visibility } from "./visibility.ts"

export const TRACK_JOB = "track"
export const TRACKING_TOPIC = "github.tracking"

export type PauseReason =
  | "not_connected"
  | "github_access"
  | "task_access"
  | "delegation"
  | "no_column"

type ItemState = "open" | "closed" | "merged"

interface Seen {
  readonly state: ItemState
  /** GitHub's own address of it, stored instead of what was typed. */
  readonly url: string
  readonly changedAt: Date
  readonly title: string
  readonly assignees: ReadonlyArray<string>
  readonly repository: number
  readonly number: number
}

interface TrackedRow {
  readonly id: string
  readonly task_id: string
  readonly host: string
  readonly repository: string
  readonly number: number
  readonly url: string
  readonly tracked_by: string
  readonly state: ItemState | null
  readonly changed_at: Date | null
  readonly title_hash: string | null
  readonly assignees: ReadonlyArray<string> | null
  readonly share: boolean
}

interface TaskRow {
  readonly previous_column: string | null
  readonly previous_category: string | null
  readonly moved_to: string | null
  readonly moved_at: Date | null
  readonly manual_at: Date | null
  readonly paused_reason: PauseReason | null
}

/** The REST shape of an issue (or a pull request's issue). */
interface RestIssue {
  readonly number: number
  readonly title: string
  readonly state: "open" | "closed"
  readonly body?: string | null
  readonly html_url: string
  readonly repository_url: string
  readonly updated_at: string
  readonly closed_at?: string | null
  readonly assignees?: ReadonlyArray<{ readonly id: number; readonly login: string }>
  readonly pull_request?: { readonly merged_at?: string | null }
}

const finished = (state: ItemState | null) => state === "closed" || state === "merged"

/** Why a task moved, by the state its item reached; `{link}` names the item per reader. */
const REASONS: Readonly<Record<ItemState, LocalizedText>> = {
  merged: {
    en: "GitHub: {link} was merged",
    es: "GitHub: {link} se fusionó",
    "pt-BR": "GitHub: {link} foi mesclado",
  },
  closed: {
    en: "GitHub: {link} was closed",
    es: "GitHub: {link} se cerró",
    "pt-BR": "GitHub: {link} foi fechado",
  },
  open: {
    en: "GitHub: {link} was reopened",
    es: "GitHub: {link} se reabrió",
    "pt-BR": "GitHub: {link} foi reaberto",
  },
}

/** The member directory's most people per search. */
const AUDIENCE = 50

/**
 * Every tracked item is looked at with its tracker's token on each change and every 10 minutes:
 * caps keep one task's look short and one person from filling the component's job slot.
 */
const ITEMS_PER_TASK = 20
const ITEMS_PER_PERSON = 500
/** Tasks one scheduled or host-wide run looks at before handing the rest to the next. */
const TASKS_PER_RUN = 10

/**
 * What a tracked row keeps of the title, to tell a change: a hash, so the title of a private item
 * is in neither the component's tables nor the tracker's export.
 */
const titleHash = (title: string) => createHash("sha256").update(title).digest("hex")

const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((item) => b.includes(item))

export class Tracking {
  constructor(
    private readonly host: ServerHost,
    private readonly apps: Apps,
    private readonly accounts: Accounts,
    private readonly repositories: Repositories,
    private readonly visibility: Visibility,
    private readonly policy: Policy,
  ) {}

  // --- Looking at an item ----------------------------------------------------------------------

  /**
   * The item as the person's own token sees it, following a transfer; nothing else is asked, so a
   * private item they cannot see and one that does not exist answer alike.
   */
  private async seenBy(
    userId: string,
    hostName: string,
    repo: RepoName,
    number: number,
    signal?: AbortSignal,
  ): Promise<Seen | "no_account" | "no_access"> {
    let linked = false
    for (const app of await this.apps.onHost(hostName)) {
      const credential = await this.accounts.credential(userId, app, signal)
      if (credential === null) continue
      linked = true
      const reply = await this.apps.client.request(
        `${endpoints(hostName).api}${pathOf(repo)}/issues/${number}`,
        { credential, ...(signal === undefined ? {} : { signal }) },
      )
      if (reply.status !== 200) continue
      const issue = reply.body as RestIssue
      const now = await this.repositoryOf(hostName, issue.repository_url, credential, signal)
      if (now === null) continue
      const state: ItemState = issue.pull_request?.merged_at
        ? "merged"
        : issue.state === "closed"
          ? "closed"
          : "open"
      return {
        url: issue.html_url,
        state,
        changedAt: new Date(
          state === "open" ? issue.updated_at : (issue.closed_at ?? issue.updated_at),
        ),
        title: issue.title,
        // By GitHub's numeric id: a login can be renamed and then taken by someone else.
        assignees: (issue.assignees ?? []).map((assignee) => String(assignee.id)).toSorted(),
        repository: now,
        number: issue.number,
      }
    }
    return linked ? "no_access" : "no_account"
  }

  /** The id of the repository an issue names, known here or asked with the person's token. */
  private async repositoryOf(
    hostName: string,
    url: string,
    credential: Credential,
    signal: AbortSignal | undefined,
  ): Promise<number | null> {
    const byId = /\/repositories\/(\d+)$/.exec(url)
    if (byId !== null) return Number(byId[1])
    const byName = /\/repos\/([^/]+)\/([^/]+)$/.exec(url)
    if (byName === null || !isRepoName(byName[1]!, byName[2]!)) return null
    const known = this.repositories.idOf(hostName, byName[1]!, byName[2]!)
    if (known !== undefined) return known
    const reply = await this.apps.client.request(
      `${endpoints(hostName).api}${pathOf({ owner: byName[1]!, name: byName[2]! })}`,
      { credential, ...(signal === undefined ? {} : { signal }) },
    )
    if (reply.status !== 200) return null
    return (await this.repositories.learn(hostName, reply.body as RestRepository)).id
  }

  // --- Adding and removing ---------------------------------------------------------------------

  /** The person's delegation for tracking, given once and given again after a revocation. */
  private async delegationOf(person: Person): Promise<string> {
    const [kept] = await this.host.db.query<{ delegation: string }>(
      "select delegation from trackers where user_id = $1",
      [person.userId],
    )
    if (kept !== undefined) {
      try {
        await this.host.delegations.use(kept.delegation)
        return kept.delegation
      } catch {
        // Revoked or no longer valid: ask for a new one below.
      }
    }
    const delegation = await this.host.delegations.grant(
      person,
      "Move and update tasks that track GitHub issues and pull requests",
    )
    await this.host.db.query(
      `insert into trackers (user_id, delegation) values ($1, $2)
       on conflict (user_id) do update set delegation = excluded.delegation`,
      [person.userId, delegation],
    )
    return delegation
  }

  /**
   * Starts tracking an issue or pull request by its address. `null` when added; otherwise the
   * status and message to answer: the item is refused as not found unless the person's own token
   * sees it, so nothing about it leaks.
   */
  async add(
    person: Person,
    taskId: string,
    url: string,
    share: boolean,
  ): Promise<{ readonly status: number; readonly message: string } | null> {
    const task = await this.host.tasks.get(person.userId, taskId)
    if (task === null) return { status: 404, message: "No such task" }
    if (!(await this.host.people.can(person.userId, "task.move", taskId))) {
      return { status: 403, message: "You may not move this task" }
    }
    let address: URL
    try {
      address = new URL(url)
    } catch {
      return { status: 400, message: "That is not an address" }
    }
    const target = parseAddress(address, this.policy.hosts, (host, owner, name) =>
      this.repositories.idOf(host, owner, name),
    )
    if (target === null || (target.ref.kind !== "issue" && target.ref.kind !== "pull")) {
      return { status: 400, message: "Only issues and pull requests can be tracked" }
    }
    const [counts] = await this.host.db.query<{ task: number; person: number }>(
      `select (select count(*) from tracked where task_id = $1)::int as task,
              (select count(*) from tracked where tracked_by = $2)::int as person`,
      [taskId, person.userId],
    )
    if (counts!.task >= ITEMS_PER_TASK)
      return {
        status: 409,
        message: `A task tracks at most ${ITEMS_PER_TASK} issues and pull requests`,
      }
    if (counts!.person >= ITEMS_PER_PERSON)
      return {
        status: 409,
        message: `You track at most ${ITEMS_PER_PERSON} issues and pull requests`,
      }
    // Only the person's own token is asked, and only once they have one: without an account the
    // answer is the same whether the item exists or not.
    const seen = await this.seenBy(person.userId, target.host, target.repo, target.ref.number)
    if (seen === "no_account") return { status: 409, message: "Connect your GitHub account first" }
    if (seen === "no_access")
      return { status: 404, message: "Your GitHub account does not see that item" }
    await this.delegationOf(person)
    await this.host.db.query(
      `insert into tracked (task_id, host, repository, number, url, tracked_by, state, changed_at, share)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (task_id, host, repository, number) do update set tracked_by = excluded.tracked_by,
         share = excluded.share`,
      [
        taskId,
        target.host,
        seen.repository,
        seen.number,
        seen.url,
        person.userId,
        seen.state,
        seen.changedAt,
        share,
      ],
    )
    await this.host.db.query(
      "insert into task_tracking (task_id) values ($1) on conflict do nothing",
      [taskId],
    )
    await this.sync(taskId)
    return null
  }

  /**
   * The tracker agrees (or no longer does) that the title and assignees of a private item they
   * track may be written to the task. Agreeing follows them from the next look on.
   */
  async share(userId: string, taskId: string, id: string, share: boolean): Promise<boolean> {
    const changed = await this.host.db.query(
      `update tracked set share = $4, title_hash = case when $4 then null else title_hash end,
         assignees = case when $4 then null else assignees end
       where task_id = $1 and id = $2 and tracked_by = $3
       returning 1`,
      [taskId, id, userId, share],
    )
    if (changed.length === 0) return false
    await this.sync(taskId)
    return true
  }

  /**
   * Who can see the task, as the member directory shows them to `userId`: whom a private item's
   * title and assignees would reach. The directory gives at most 50 people; `more` says there may
   * be others.
   */
  async audience(userId: string, taskId: string) {
    if ((await this.host.tasks.get(userId, taskId)) === null) return null
    const members = await this.host.people.search(userId, "", AUDIENCE)
    const people: Array<{ readonly id: string; readonly name: string }> = []
    for (const member of members) {
      if (await this.host.people.can(member.id, "task.read", taskId))
        people.push({ id: member.id, name: member.name })
    }
    return { people, more: members.length === AUDIENCE }
  }

  /** By the item's own id: who may move the task may stop tracking an item they cannot see. */
  async remove(userId: string, taskId: string, id: string): Promise<boolean> {
    if (!(await this.host.people.can(userId, "task.move", taskId))) return false
    await this.host.db.query("delete from tracked where task_id = $1 and id = $2", [taskId, id])
    await this.sync(taskId)
    await this.host.realtime.publish({ to: "readers", itemId: taskId }, TRACKING_TOPIC, { taskId })
    return true
  }

  // --- Following the items ---------------------------------------------------------------------

  private async pause(taskId: string, reason: PauseReason | null, was: PauseReason | null) {
    if (reason === was) return
    await this.host.db.query(
      "update task_tracking set paused_reason = $2, paused_at = case when $2::text is null then null else now() end where task_id = $1",
      [taskId, reason],
    )
    await this.host.realtime.publish({ to: "readers", itemId: taskId }, TRACKING_TOPIC, { taskId })
  }

  /**
   * Looks at every item a task tracks with its tracker's token and acts on what changed since the
   * last look. Pauses when any tracker cannot look; resumes when all can.
   */
  async sync(taskId: string, signal?: AbortSignal): Promise<void> {
    const rows = await this.host.db.query<TrackedRow>(
      "select * from tracked where task_id = $1 order by added_at, repository, number",
      [taskId],
    )
    if (rows.length === 0) {
      await this.host.db.query("delete from task_tracking where task_id = $1", [taskId])
      return
    }
    const [tracking] = await this.host.db.query<TaskRow>(
      "insert into task_tracking (task_id) values ($1) on conflict (task_id) do update set task_id = excluded.task_id returning *",
      [taskId],
    )
    const looks: Array<{ row: TrackedRow; person: Person; task: TaskSummary; seen: Seen }> = []
    let reason: PauseReason | null = null
    for (const row of rows) {
      const found = await this.look(row, signal)
      if (typeof found === "string") {
        reason ??= found
        continue
      }
      looks.push({ row, ...found })
    }
    if (reason !== null) {
      await this.pause(taskId, reason, tracking!.paused_reason)
      return
    }
    const first = looks[0]!
    const settings = this.host.settings.project(first.task.projectId)
    const moved = await this.move(taskId, tracking!, looks, settings)
    if (moved !== null) {
      await this.pause(taskId, moved, tracking!.paused_reason)
      return
    }
    await this.follow(taskId, first, settings)
    for (const { row, seen } of looks) {
      await this.host.db.query(
        `update tracked set state = $5, changed_at = $6, title_hash = $7, assignees = $8::text[], repository = $9, number = $10
         where task_id = $1 and host = $2 and repository = $3 and number = $4`,
        [
          taskId,
          row.host,
          row.repository,
          row.number,
          seen.state,
          seen.changedAt,
          titleHash(seen.title),
          seen.assignees,
          seen.repository,
          seen.number,
        ],
      )
    }
    // The task's section and its card's mark show the states.
    if (looks.some(({ row, seen }) => row.state !== seen.state))
      await this.host.realtime.publish({ to: "readers", itemId: taskId }, TRACKING_TOPIC, {
        taskId,
      })
    await this.pause(taskId, null, tracking!.paused_reason)
  }

  /** The tracker, the task as they see it and the item as their token sees it, or why not. */
  private async look(
    row: TrackedRow,
    signal: AbortSignal | undefined,
  ): Promise<{ person: Person; task: TaskSummary; seen: Seen } | PauseReason> {
    const [tracker] = await this.host.db.query<{ delegation: string }>(
      "select delegation from trackers where user_id = $1",
      [row.tracked_by],
    )
    if (tracker === undefined) return "delegation"
    let person: Person
    try {
      person = await this.host.delegations.use(tracker.delegation)
    } catch {
      return "delegation"
    }
    const task = await this.host.tasks.get(person.userId, row.task_id)
    if (task === null || !(await this.host.people.can(person.userId, "task.move", row.task_id)))
      return "task_access"
    const seen = await this.seenBy(
      person.userId,
      row.host,
      { id: Number(row.repository) },
      row.number,
      signal,
    )
    if (seen === "no_account") return "not_connected"
    if (seen === "no_access") return "github_access"
    return { person, task, seen }
  }

  /** Moves the task for items that finished or reopened; a reason when it cannot. */
  private async move(
    taskId: string,
    tracking: TaskRow,
    looks: ReadonlyArray<{ row: TrackedRow; person: Person; task: TaskSummary; seen: Seen }>,
    settings: SettingsScope,
  ): Promise<PauseReason | null> {
    // Reopened and closed again between two looks: the same state, but a later change of it.
    const changed = looks.filter(
      (look) =>
        look.row.state !== null &&
        (look.row.state !== look.seen.state ||
          (look.row.changed_at !== null && look.seen.changedAt > look.row.changed_at)),
    )
    const closing = changed.filter(
      (look) =>
        finished(look.seen.state) &&
        (!finished(look.row.state) || look.row.state === look.seen.state),
    )
    const reopening = changed.filter(
      (look) => finished(look.row.state) && !finished(look.seen.state),
    )
    if (closing.length === 0 && reopening.length === 0) return null
    // A person who moved the task after the item changed wins.
    const latest = Math.max(...changed.map((look) => look.seen.changedAt.getTime()))
    if (tracking.manual_at !== null && tracking.manual_at.getTime() > latest) return null
    const task = looks[0]!.task
    if (closing.length > 0) {
      if ((await settings.get<boolean>("move_on_finish")) === false) return null
      if (
        (await settings.get<boolean>("wait_for_all")) === true &&
        !looks.every((look) => finished(look.seen.state))
      ) {
        return null
      }
      const { person, row, seen } = closing[0]!
      const columns = await this.host.tasks.columns(person.userId, task.boardId)
      if (columns === null) return "task_access"
      const target = await this.finishColumn(
        task.projectId,
        columns,
        String((await settings.get("finish_column")) ?? ""),
      )
      if (target === null) return "no_column"
      if (target.id === task.columnId) return null
      const from = columns.find((column) => column.id === task.columnId)
      await this.moveTo(taskId, person, target.id, row.url, REASONS[seen.state], {
        id: task.columnId,
        category: from?.category ?? null,
      })
      return null
    }
    if ((await settings.get<boolean>("move_on_reopen")) === false) return null
    // Only a move of ours is undone, and only while the task still sits where we put it.
    if (
      tracking.moved_to === null ||
      tracking.moved_to !== task.columnId ||
      tracking.previous_category === null
    )
      return null
    const { person, row } = reopening[0]!
    const columns = await this.host.tasks.columns(person.userId, task.boardId)
    if (columns === null) return "task_access"
    const back =
      columns.find(
        (column) =>
          column.id === tracking.previous_column && column.category === tracking.previous_category,
      ) ?? columns.find((column) => column.category === tracking.previous_category)
    if (back === undefined) return "no_column"
    await this.moveTo(taskId, person, back.id, row.url, REASONS.open, null)
    return null
  }

  /** The project's chosen column, or the first of the category it had, or the first done one. */
  private async finishColumn(
    projectId: string,
    columns: ReadonlyArray<ColumnSummary>,
    chosen: string,
  ) {
    if (chosen === "") return columns.find((column) => column.category === "done") ?? null
    const [remembered] = await this.host.db.query<{ category: string }>(
      "select category from finish_columns where project_id = $1 and column_id = $2",
      [projectId, chosen],
    )
    const found = columns.find((column) => column.id === chosen)
    if (
      found !== undefined &&
      (remembered === undefined || remembered.category === found.category)
    ) {
      if (remembered === undefined) {
        await this.host.db.query(
          "insert into finish_columns (project_id, column_id, category) values ($1, $2, $3) on conflict do nothing",
          [projectId, chosen, found.category],
        )
      }
      return found
    }
    const category = remembered?.category ?? "done"
    return columns.find((column) => column.category === category) ?? null
  }

  private async moveTo(
    taskId: string,
    person: Person,
    columnId: string,
    url: string,
    reason: LocalizedText,
    from: { readonly id: string; readonly category: string | null } | null,
  ) {
    await this.host.db.query(
      from === null
        ? "update task_tracking set moved_to = null, moved_at = null, previous_column = null, previous_category = null where task_id = $1"
        : "update task_tracking set moved_to = $2, moved_at = now(), previous_column = $3, previous_category = $4 where task_id = $1",
      from === null ? [taskId] : [taskId, columnId, from.id, from.category],
    )
    // The task's history shows the move as the component acting for the tracker, with the item
    // as each reader may see it: its title, or "a linked item".
    const key = this.keyOf(url)
    await this.host.tasks.move(person, taskId, columnId, {
      reason: {
        text: reason,
        ...(key === null ? {} : { link: { id: LINK, key: key.slice(`github:${LINK}:`.length) } }),
      },
    })
  }

  /**
   * The title and assignees follow the first item when it changed them (or was just added): of a
   * public item, or of a private one its tracker agreed to share.
   */
  private async follow(
    taskId: string,
    first: { row: TrackedRow; person: Person; task: TaskSummary; seen: Seen },
    settings: SettingsScope,
  ) {
    const { row, person, task, seen } = first
    if (!row.share && (await this.repositories.byId(row.host, seen.repository))?.private !== false)
      return
    const patch: { title?: string; assignees?: ReadonlyArray<string> } = {}
    if (
      (await settings.get<boolean>("follow_title")) === true &&
      row.title_hash !== titleHash(seen.title) &&
      task.title !== seen.title
    ) {
      patch.title = seen.title.slice(0, 500)
    }
    if (
      (await settings.get<boolean>("follow_assignees")) === true &&
      (row.assignees === null || !sameSet(row.assignees, seen.assignees))
    ) {
      const linked = await this.host.db.query<{ user_id: string }>(
        `select user_id from accounts
         where app in (select id from apps where host = $1) and github_id = any($2::bigint[])`,
        [row.host, seen.assignees],
      )
      const everyLinked = await this.host.db.query<{ user_id: string }>(
        "select distinct user_id from accounts where app in (select id from apps where host = $1)",
        [row.host],
      )
      const github = new Set(everyLinked.map((account) => account.user_id))
      const assignees = new Set(task.assignees.filter((userId) => !github.has(userId)))
      for (const account of linked) {
        if ((await this.host.tasks.get(account.user_id, taskId)) !== null)
          assignees.add(account.user_id)
      }
      if (!sameSet([...assignees], task.assignees)) patch.assignees = [...assignees]
    }
    if (patch.title === undefined && patch.assignees === undefined) return
    await this.host.tasks.update(person, taskId, patch)
  }

  // --- What triggers a look --------------------------------------------------------------------

  /** Items changed on GitHub: the tasks tracking them look again, each in its own job. */
  async itemsChanged(
    hostName: string,
    repository: number,
    numbers: ReadonlyArray<number>,
    signal: AbortSignal,
  ): Promise<void> {
    const tasks = await this.host.db.query<{ task_id: string }>(
      "select distinct task_id from tracked where host = $1 and repository = $2 and number = any($3::int[])",
      [hostName, repository, numbers],
    )
    for (const { task_id } of tasks) {
      await this.host.jobs.enqueue(
        TRACK_JOB,
        { taskId: task_id },
        { singletonKey: `track:${task_id}` },
      )
    }
    await this.suggest(hostName, repository, numbers, signal)
  }

  /** What people may see on a host changed: every task tracking items there looks again. */
  async accessChanged(hostName: string): Promise<void> {
    await this.host.jobs.enqueue(
      TRACK_JOB,
      { host: hostName },
      { singletonKey: `track:host:${hostName}` },
    )
  }

  /**
   * The `track` job: one task, or (for a host, a tracker, or every tracking task on the schedule) a few tasks
   * per run, the next ones in a job of their own, so no run holds the component's one job slot for
   * long and deliveries are handled between them.
   */
  async run(data: unknown, signal: AbortSignal): Promise<void> {
    const input = (typeof data === "object" && data !== null ? data : {}) as {
      taskId?: unknown
      host?: unknown
      trackedBy?: unknown
      after?: unknown
    }
    if (typeof input.taskId === "string") {
      await this.sync(input.taskId, signal)
      return
    }
    const hostName = typeof input.host === "string" ? input.host : null
    const trackedBy = typeof input.trackedBy === "string" ? input.trackedBy : null
    const after = typeof input.after === "string" ? input.after : ""
    const tasks = await this.host.db.query<{ task_id: string }>(
      `select distinct task_id from tracked
       where ($1::text is null or host = $1) and ($2::text is null or tracked_by = $2) and task_id > $3
       order by task_id limit ${TASKS_PER_RUN}`,
      [hostName, trackedBy, after],
    )
    for (const { task_id } of tasks) {
      if (signal.aborted) return
      try {
        await this.sync(task_id, signal)
      } catch (error) {
        this.host.log.warn("Looking at a tracked task failed", {
          taskId: task_id,
          error: String(error),
        })
      }
    }
    const last = tasks.at(-1)?.task_id
    if (tasks.length === TASKS_PER_RUN && last !== undefined) {
      await this.host.jobs.enqueue(
        TRACK_JOB,
        { host: hostName, trackedBy, after: last },
        { singletonKey: `track:${hostName ?? "*"}:${trackedBy ?? "*"}:${last}` },
      )
    }
  }

  /** A person moved the task: unless it is our own move, they win until an item changes. */
  async taskChanged(
    event: ComponentEvent<{ readonly kind: string; readonly columnId?: string | null }>,
  ): Promise<void> {
    const taskId = event.entityId
    if (taskId === null) return
    if (event.data.kind === "deleted") {
      await this.host.db.query("delete from tracked where task_id = $1", [taskId])
      await this.host.db.query("delete from task_tracking where task_id = $1", [taskId])
      return
    }
    if (event.data.kind !== "moved") return
    await this.host.db.query(
      "update task_tracking set manual_at = now() where task_id = $1 and moved_to is distinct from $2",
      [taskId, event.data.columnId ?? null],
    )
  }

  /** A tracker was deactivated or came back: their tasks pause, or resume. */
  async personChanged(userId: string): Promise<void> {
    await this.host.jobs.enqueue(
      TRACK_JOB,
      { trackedBy: userId },
      { singletonKey: `track:person:${userId}` },
    )
  }

  /** A tracker revoked their delegation: their tasks pause until they track again. */
  async revoked(userId: string): Promise<void> {
    await this.host.db.query("delete from trackers where user_id = $1", [userId])
    await this.personChanged(userId)
  }

  // --- Suggestions -----------------------------------------------------------------------------

  /** Records which task keys changed items name, read with the installation's token. */
  private async suggest(
    hostName: string,
    repository: number,
    numbers: ReadonlyArray<number>,
    signal: AbortSignal,
  ) {
    const known = await this.repositories.byId(hostName, repository)
    const reader = await this.apps.readerFor(hostName, known, signal)
    if (reader === null) return
    for (const number of numbers) {
      const reply = await this.apps.client.request(
        `${endpoints(hostName).api}/repositories/${repository}/issues/${number}`,
        { credential: reader.credential, signal },
      )
      if (reply.status !== 200) continue
      const issue = reply.body as RestIssue
      // Tasks named in the title or description, such as `engineering#142`; `owner/repo#142` is
      // GitHub's own.
      const refs = new Set(
        findTaskRefs(`${issue.title}\n${issue.body ?? ""}`).map((found) =>
          taskRef(found.slug, found.number),
        ),
      )
      for (const ref of refs) {
        await this.host.db.query(
          `insert into suggestions (task_ref, host, repository, number, url) values ($1, $2, $3, $4, $5)
           on conflict (task_ref, host, repository, number) do update set url = excluded.url, seen_at = now()`,
          [ref, hostName, repository, issue.number, issue.html_url],
        )
      }
    }
  }

  async dismiss(
    userId: string,
    taskId: string,
    hostName: string,
    repository: number,
    number: number,
  ): Promise<boolean> {
    const task = await this.host.tasks.get(userId, taskId)
    if (task === null || !(await this.host.people.can(userId, "task.move", taskId))) return false
    await this.host.db.query(
      "update suggestions set dismissed = true where task_ref = $1 and host = $2 and repository = $3 and number = $4",
      [task.ref, hostName, repository, number],
    )
    return true
  }

  // --- What a task shows -----------------------------------------------------------------------

  /** The stored key of an address, as core records it, for the links API. */
  private keyOf(url: string): string | null {
    try {
      const target = parseAddress(new URL(url), this.policy.hosts, (host, owner, name) =>
        this.repositories.publicIdOf(host, owner, name),
      )
      return target === null ? null : `github:item:${formatKey(target)}`
    } catch {
      return null
    }
  }

  /**
   * The repository when the person may see it (public, or their own token sees it), else `null`;
   * `known` keeps the answers of one request.
   */
  private async seenRepository(
    userId: string,
    hostName: string,
    id: string | number,
    known: Map<string, Repository | null>,
  ): Promise<Repository | null> {
    const cacheKey = `${hostName}:${id}`
    const kept = known.get(cacheKey)
    if (kept !== undefined) return kept
    const repository = await this.repositories.byId(hostName, Number(id))
    let seen: Repository | null = null
    if (repository !== null) {
      try {
        const answer = await this.visibility.of(userId, repository, AbortSignal.timeout(5000))
        if (answer === "visible" || answer === "public") seen = repository
      } catch {
        // Not known now: hidden, and nothing kept.
      }
    }
    known.set(cacheKey, seen)
    return seen
  }

  /**
   * What the cards of `taskIds` show of their tracking, as `userId` may see it: for each task they
   * may read, why its tracking is paused and the kind and state of each item they may see. Tasks
   * with nothing to show are left out; an item they may not see is not even counted.
   */
  async marks(userId: string, taskIds: ReadonlyArray<string>) {
    const rows = await this.host.db.query<
      Pick<TrackedRow, "task_id" | "host" | "repository" | "url" | "state">
    >(
      `select task_id, host, repository, url, state from tracked
       where task_id = any($1::text[]) order by added_at, repository, number`,
      [taskIds],
    )
    const paused = await this.host.db.query<{ task_id: string; paused_reason: PauseReason }>(
      "select task_id, paused_reason from task_tracking where task_id = any($1::text[]) and paused_reason is not null",
      [taskIds],
    )
    const readable = new Map<string, boolean>()
    const reads = async (taskId: string) => {
      let answer = readable.get(taskId)
      if (answer === undefined) {
        answer = (await this.host.tasks.get(userId, taskId)) !== null
        readable.set(taskId, answer)
      }
      return answer
    }
    const known = new Map<string, Repository | null>()
    const marks: Record<
      string,
      {
        paused: PauseReason | null
        items: Array<{ readonly kind: "issue" | "pull"; readonly state: ItemState | null }>
      }
    > = {}
    for (const row of paused) {
      if (await reads(row.task_id)) marks[row.task_id] = { paused: row.paused_reason, items: [] }
    }
    for (const row of rows) {
      if (!(await reads(row.task_id))) continue
      if ((await this.seenRepository(userId, row.host, row.repository, known)) === null) continue
      ;(marks[row.task_id] ??= { paused: null, items: [] }).items.push({
        kind: /\/pull\/\d+$/.test(row.url) ? "pull" : "issue",
        state: row.state,
      })
    }
    return marks
  }

  /**
   * The task's tracking as one person may see it: the items they may see by key and address (their
   * cards, with their state, come from the links API, per viewer), the others by their id alone;
   * why it is paused, and suggestions of items the person may see. `null` when they may not read
   * the task.
   */
  async view(userId: string, taskId: string) {
    const task = await this.host.tasks.get(userId, taskId)
    if (task === null) return null
    const rows = await this.host.db.query<TrackedRow>(
      "select * from tracked where task_id = $1 order by added_at, repository, number",
      [taskId],
    )
    const [tracking] = await this.host.db.query<TaskRow>(
      "select * from task_tracking where task_id = $1",
      [taskId],
    )
    const suggested = await this.host.db.query<{
      host: string
      repository: string
      number: number
      url: string
    }>(
      `select s.host, s.repository, s.number, s.url from suggestions s
       where s.task_ref = $1 and not s.dismissed
         and not exists (select 1 from tracked t where t.task_id = $2 and t.host = s.host
                         and t.repository = s.repository and t.number = s.number)
       order by s.seen_at desc limit 20`,
      [task.ref, taskId],
    )
    const suggestions: Array<{
      key: string | null
      url: string
      host: string
      repository: number
      number: number
    }> = []
    const known = new Map<string, Repository | null>()
    for (const item of suggested) {
      const repository = await this.seenRepository(userId, item.host, item.repository, known)
      if (repository === null) continue
      suggestions.push({
        key: this.keyOf(item.url),
        url: item.url,
        host: item.host,
        repository: repository.id,
        number: item.number,
      })
    }
    const items = []
    for (const row of rows) {
      const repository = await this.seenRepository(userId, row.host, row.repository, known)
      items.push(
        repository === null
          ? { id: row.id, visible: false as const }
          : {
              id: row.id,
              visible: true as const,
              key: this.keyOf(row.url),
              url: row.url,
              private: repository.private !== false,
              trackedBy: row.tracked_by,
              shared: row.share,
            },
      )
    }
    return { paused: tracking?.paused_reason ?? null, items, suggestions }
  }
}
