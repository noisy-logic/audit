/**
 * A project's weekly digest. Someone who may change the project's settings turns it on, choosing
 * the channel (the project's own by default) and giving the assistant a delegation; every Monday
 * the model summarizes the project's tasks that changed in the week, as that person reads them and
 * only those every reader of the channel may read too, and the assistant posts the summary there
 * for them. A week without such a change posts nothing. When the delegation is revoked, or the
 * person may no longer change the project's settings or read the channel, the digest stops and
 * tells them so.
 */
import type { Person, ServerHost } from "@audit/component-sdk/server"
import type { Access } from "./access.ts"
import { isUuid } from "./config.ts"
import { generateFor } from "./generate.ts"
import { forbidden, invalid, messageOf, notFound } from "./http.ts"
import type { Models } from "./models.ts"
import { taskName } from "./workspace-tools.ts"

/** Tasks changed within this window are summarized. */
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000
const MAX_TASKS = 40

const INSTRUCTIONS = [
  "Summarize this project's activity for the week in at most six short bullet points.",
  "Use only the items below. Do not invent work. Return only the bullet points.",
].join("\n")

/** A project's digest as its settings show it. */
export interface DigestState {
  readonly enabled: boolean
  readonly channelId: string | null
  /** Who turned it on: the digest reads and posts as them. */
  readonly enabledBy: string | null
}

export interface Digests {
  readonly get: (userId: string, projectId: string) => Promise<DigestState>
  /** Turns it on (in `channelId`, else the project's channel) or off, as `person`. */
  readonly set: (
    person: Person,
    projectId: string,
    input: { readonly enabled: boolean; readonly channelId?: string | undefined },
  ) => Promise<DigestState>
  /** The weekly run: one job per project that has it on. */
  readonly enqueueAll: () => Promise<void>
  /** Posts one project's digest, if anything changed. */
  readonly post: (projectId: string) => Promise<void>
  /** A delegation was revoked: the digests it carried stop, and their people hear of it. */
  readonly revoked: (delegationId: string) => Promise<void>
}

interface Row {
  readonly project_id: string
  readonly enabled_by: string
  readonly delegation_id: string
  readonly channel_id: string
}

export const DIGEST_JOB = "digest"

const stateOf = (found: Row | undefined): DigestState =>
  found === undefined
    ? { enabled: false, channelId: null, enabledBy: null }
    : { enabled: true, channelId: found.channel_id, enabledBy: found.enabled_by }

export const createDigests = (deps: {
  readonly host: ServerHost
  readonly access: Access
  readonly models: Models
}): Digests => {
  const { host } = deps

  const row = async (projectId: string) =>
    (await host.db.query<Row>("select * from ai_digests where project_id = $1", [projectId]))[0]

  /** The project as the person reads it; 404 for one they may not read. */
  const readable = async (userId: string, projectId: string) => {
    const project = isUuid(projectId) ? await host.projects.get(userId, projectId) : null
    if (project === null) throw notFound()
    return project
  }

  const revokeQuietly = (delegationId: string) =>
    host.delegations.revoke(delegationId).catch((error: unknown) => {
      host.log.warn("Revoking a digest's delegation failed", { error: messageOf(error) })
    })

  /** Stops the digest the row describes, if it still does, and tells the person why. */
  const stop = async (found: Row, reason: string) => {
    const removed = await host.db.query<{ project_id: string }>(
      "delete from ai_digests where project_id = $1 and delegation_id = $2 returning project_id",
      [found.project_id, found.delegation_id],
    )
    if (removed.length === 0) return
    await revokeQuietly(found.delegation_id)
    const project = await host.projects.get(found.enabled_by, found.project_id).catch(() => null)
    await host.notifications.send({
      userId: found.enabled_by,
      kind: "digest",
      title: `The weekly digest of ${project === null ? "a project" : project.name} stopped`,
      body: reason,
      path: "/",
      groupKey: `digest:${found.project_id}`,
    })
  }

  const get: Digests["get"] = async (userId, projectId) => {
    await readable(userId, projectId)
    return stateOf(await row(projectId))
  }

  const set: Digests["set"] = async (person, projectId, input) => {
    const userId = person.userId
    const project = await readable(userId, projectId)
    if (!(await host.people.can(userId, "project.settings", projectId))) {
      throw forbidden("Changing the digest needs the project's settings")
    }
    const before = await row(projectId)
    if (!input.enabled) {
      if (before !== undefined) {
        await host.db.query("delete from ai_digests where project_id = $1", [projectId])
        await revokeQuietly(before.delegation_id)
        await host.trail.record({ action: "digest.disabled", as: person, details: { projectId } })
      }
      return stateOf(undefined)
    }
    const channelId = input.channelId ?? (await host.projects.channel(userId, projectId))
    if (channelId === null) throw invalid("This project has no channel to post the digest in")
    const channel = isUuid(channelId) ? await host.items.get(userId, channelId) : null
    if (channel === null || channel.type !== "channel" || channel.projectId !== projectId) {
      throw invalid("The digest goes to one of the project's channels you can read")
    }
    const delegationId = await host.delegations.grant(person, `Weekly digest of ${project.name}`)
    const [saved] = await host.db.query<Row>(
      `insert into ai_digests (project_id, enabled_by, delegation_id, channel_id)
       values ($1, $2, $3, $4)
       on conflict (project_id) do update set enabled_by = $2, delegation_id = $3, channel_id = $4,
         created_at = now()
       returning *`,
      [projectId, userId, delegationId, channelId],
    )
    if (before !== undefined) await revokeQuietly(before.delegation_id)
    await host.trail.record({
      action: "digest.enabled",
      as: person,
      details: { projectId, channelId },
    })
    return stateOf(saved)
  }

  const enqueueAll: Digests["enqueueAll"] = async () => {
    const rows = await host.db.query<{ project_id: string }>("select project_id from ai_digests")
    for (const { project_id } of rows) {
      await host.jobs.enqueue(
        DIGEST_JOB,
        { projectId: project_id },
        { singletonKey: `digest:${project_id}` },
      )
    }
  }

  const post: Digests["post"] = async (projectId) => {
    const found = await row(projectId)
    if (found === undefined) return
    const userId = found.enabled_by
    let person: Person
    try {
      person = await host.delegations.use(found.delegation_id)
    } catch (error) {
      await stop(found, `The permission you gave the assistant ended: ${messageOf(error)}`)
      return
    }
    if (!(await host.people.can(userId, "project.settings", projectId))) {
      await stop(found, "You may no longer change this project's settings.")
      return
    }
    const channel = await host.items.get(userId, found.channel_id)
    if (channel === null) {
      await stop(found, "You can no longer read the channel it posts in.")
      return
    }
    // What the person reads of the project, and of that only what every reader of the channel
    // may read too: a guest added to the channel never learns of a task they could not open.
    const changed = await host.tasks.list(userId, {
      projectId,
      updatedFrom: new Date(Date.now() - WINDOW_MS),
      limit: MAX_TASKS,
    })
    if (changed.length === 0) return
    const shared = new Set(
      await host.items.sharedWithReadersOf(
        found.channel_id,
        changed.map((task) => task.id),
      ),
    )
    const tasks = changed.filter((task) => shared.has(task.id))
    if (tasks.length === 0) return
    let summary: string | null
    try {
      const allowed = await deps.access.allow(userId, "summaries")
      summary = await generateFor(
        deps,
        userId,
        "summaries",
        allowed,
        INSTRUCTIONS,
        tasks
          .map((task) => `- ${taskName(task)} ${task.title}${task.done ? " (done)" : ""}`)
          .join("\n"),
      )
    } catch (error) {
      // AI off, over the budget or the model failing: no digest this week.
      host.log.info("Digest skipped", { projectId, reason: messageOf(error) })
      return
    }
    if (summary === null) return
    // Turned off, given to someone else or moved while the model wrote: not this one.
    const now = await row(projectId)
    if (
      now === undefined ||
      now.delegation_id !== found.delegation_id ||
      now.channel_id !== found.channel_id
    ) {
      return
    }
    await host.chat.post(person.assistant(), found.channel_id, summary)
  }

  const revoked: Digests["revoked"] = async (delegationId) => {
    const rows = await host.db.query<Row>("select * from ai_digests where delegation_id = $1", [
      delegationId,
    ])
    for (const found of rows) {
      await stop(found, "You revoked the permission it posted with.")
    }
  }

  return { get, set, enqueueAll, post, revoked }
}
