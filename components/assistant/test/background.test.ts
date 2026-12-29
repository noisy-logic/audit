/**
 * What the assistant does on its own, on a real server: weekly digests and doc upkeep run through
 * the delegation of the person who turned them on, read only what that person may read and post
 * only what every reader may read; a digest stops, and says so, once the delegation or the rights
 * are gone; upkeep's suggestions show in the doc and change it only once the person accepts.
 * Linking a doc's unlinked mentions proposes links the person makes. The model is a scripted
 * server on the own network; no call reaches a real provider.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { addMembers } from "@audit/application/chat/commands"
import { applyDocEdit, importDoc, setDocRestricted } from "@audit/application/docs/commands"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { createTask, updateTask } from "@audit/application/tasks/commands"
import { startTestServer, type TestServer } from "@audit/component-sdk/testing/server"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { BoardId, ChannelId, DocId, EntityId, ProjectId, TaskId } from "@audit/domain/ids"
import { type Person, runAs } from "@audit/testkit/fixtures"
import { eventually } from "@audit/server/test/component-helpers.ts"
import { scriptedModel } from "./support/model.ts"

setDefaultTimeout(60_000)

const BASE = "/api/components/assistant"
const model = scriptedModel()
let models: Bun.Server<undefined>
let server: TestServer
let ana: { person: Person; cookie: string }
let mia: { person: Person; cookie: string }

const json = async <A>(response: Response): Promise<A> => {
  const text = await response.text()
  if (!response.ok) throw new Error(`${response.status}: ${text}`)
  return JSON.parse(text) as A
}

const as = (person: Person) => runAs(server.db, person.actor)

/** Runs one of the assistant's jobs now, as the queue would, and waits until it is done. */
const runJob = async (job: string, data: unknown = {}) => {
  const [row] = await server.db.superuser<Array<{ id: string }>>`
    insert into pgboss.job (name, data)
    values ('component.job', ${{ component: "assistant", job, data }})
    returning id`
  await waitForJob(row!.id)
}

const waitForJob = (id: string) =>
  eventually(async () => {
    const [job] = await server.db.superuser<Array<{ state: string }>>`
      select state from pgboss.job where id = ${id}`
    if (job?.state === "failed") throw new Error("The job failed")
    return job === undefined || job.state === "completed" ? true : undefined
  }, 30_000)

/** Runs the doc-upkeep reviews queued for `docId` now, instead of after their quiet minute. */
const runReviews = async (docId: string) => {
  const queued = await eventually(async () => {
    const rows = await server.db.superuser<Array<{ id: string }>>`
      update pgboss.job set start_after = now()
      where name = 'component.job' and data->>'job' = 'doc_upkeep'
        and data->'data'->>'docId' = ${docId} and state = 'created'
      returning id`
    return rows.length > 0 ? rows : undefined
  })
  for (const job of queued) await waitForJob(job.id)
  return queued.length
}

const channelOf = async (projectId: string) => {
  const [channel] = await server.db.superuser<Array<{ id: string }>>`
    select id from channels where project_id = ${projectId} and kind = 'public'`
  return channel!.id as ChannelId
}

interface TestProject {
  readonly id: ProjectId
  readonly board: BoardId
  readonly channel: ChannelId
}

const project = async (name: string, visibility?: "restricted"): Promise<TestProject> => {
  const made = await as(server.owner)(
    createProject.execute({ name, ...(visibility === undefined ? {} : { visibility }) }),
  )
  const board = (await as(server.owner)(defaultBoardId(made.id)))!
  return { id: made.id as ProjectId, board: board as BoardId, channel: await channelOf(made.id) }
}

const task = async (boardId: BoardId, title: string) =>
  (await as(server.owner)(createTask.execute({ boardId, title }))).id as TaskId

const doc = async (person: Person, title: string, markdown: string) => {
  const made = await as(person)(
    importDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title, markdown }),
  )
  await server.db.superuser`update docs set last_edited_by = ${person.userId} where id = ${made.id}`
  return made.id as DocId
}

/** A task link in its lossless form, found by id: typed refs become links with the mentions grammar. */
const taskLink = (ref: string, id: TaskId) => `[[${ref}]]<!--audit:task:${id}-->`

/** A doc's comments, with who wrote them and whether they are resolved. */
const comments = (docId: string) =>
  server.db.superuser<
    Array<{ id: string; author_id: string; assisted_by: string | null; resolved: boolean }>
  >`select id, author_id, assisted_by, resolved_at is not null as resolved
    from comments where target_id = ${docId} order by id`

const upkeepProposals = async (cookie: string) =>
  (
    await json<Array<{ id: string; command: string; status: string }>>(
      await server.fetch("GET", `${BASE}/proposals?status=pending`, cookie),
    )
  ).filter((proposal) => proposal.command === "doc_upkeep")

/** The assistant's posts in a channel, with who they are for. */
const digestPosts = async (channelId: string) => [
  ...(await server.db.superuser<Array<{ author_id: string; body_text: string }>>`
    select author_id, body_text from messages
    where channel_id = ${channelId} and assisted_by = 'assistant' order by id`),
]

const digestSwitch = (cookie: string, projectId: string, body: unknown) =>
  server.fetch("PUT", `${BASE}/projects/${projectId}/digest`, cookie, body)

const notified = async (userId: string, text: string) =>
  (
    await server.db.superuser<Array<{ payload: unknown }>>`
      select payload from notifications where user_id = ${userId}`
  ).some((row) => JSON.stringify(row.payload).includes(text))

beforeAll(async () => {
  models = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: model.handle })
  server = await startTestServer({
    enable: ["assistant"],
    privateHosts: [`assistant=127.0.0.1:${models.port}`],
  })
  ana = await server.addMember("Ana Admin", "admin")
  mia = await server.addMember("Mia Lund")
  const provider = await json<{ id: string }>(
    await server.fetch("POST", `${BASE}/admin/providers`, server.ownerCookie, {
      kind: "openai_compatible",
      name: "Local",
      baseUrl: `http://127.0.0.1:${models.port}/v1`,
      apiKey: "sk-local-0000",
      chatModel: "local-chat",
      embeddingModel: "local-embed",
      embeddingDimensions: 8,
    }),
  )
  await json(
    await server.fetch("PUT", `${BASE}/admin/settings`, server.ownerCookie, {
      enabled: true,
      defaultProviderId: provider.id,
      embeddingProviderId: provider.id,
      allowedRoles: ["owner", "admin", "member"],
      monthlyTokenBudget: null,
      conversationRetentionDays: 90,
      features: {
        assistant: true,
        semantic_search: true,
        summaries: true,
        doc_upkeep: true,
        editor: true,
        chat: true,
        board: true,
      },
      generativeUi: true,
    }),
  )
}, 120_000)

afterAll(async () => {
  await server?.stop()
  models?.stop(true)
})

describe("weekly digests", () => {
  let dig: TestProject

  beforeAll(async () => {
    dig = await project("DIG")
    await task(dig.board, "Ship the digest")
  })

  test("a project that has not opted in gets nothing", async () => {
    const before = model.prompts.length
    await runJob("digest")
    await runJob("digest", { projectId: dig.id })
    expect(await digestPosts(dig.channel)).toEqual([])
    expect(model.prompts.length).toBe(before)
  })

  test("turning it on needs the project's settings; the digest posts as the assistant for that person", async () => {
    expect((await digestSwitch(mia.cookie, dig.id, { enabled: true })).status).toBe(403)
    expect(await json(await digestSwitch(server.ownerCookie, dig.id, { enabled: true }))).toEqual({
      enabled: true,
      channelId: dig.channel,
      enabledBy: server.owner.userId,
    })
    expect(
      await json(await server.fetch("GET", `${BASE}/projects/${dig.id}/digest`, mia.cookie)),
    ).toMatchObject({ enabled: true, channelId: dig.channel })

    model.script.push({ text: "- The digest shipped." })
    const before = model.prompts.length
    // The weekly run queues one job per project.
    await runJob("digest")
    const posted = await eventually(async () => {
      const posts = await digestPosts(dig.channel)
      return posts.length > 0 ? posts : undefined
    })
    expect(posted).toEqual([{ author_id: server.owner.userId, body_text: "The digest shipped." }])
    expect(model.prompts.slice(before).join("\n")).toContain("Ship the digest")
  })

  test("only what everyone in the channel may read; a week where nothing they all read changed posts nothing", async () => {
    const insiders = await project("DGG", "restricted")
    await task(insiders.board, "Roadmap for insiders")
    await json(await digestSwitch(server.ownerCookie, insiders.id, { enabled: true }))
    const guest = await server.addMember("Gus Guest", "guest")
    await as(server.owner)(
      addMembers.execute({ channelId: insiders.channel, userIds: [guest.person.userId] } as never),
    )
    const before = model.prompts.length
    await runJob("digest", { projectId: insiders.id })
    expect(await digestPosts(insiders.channel)).toEqual([])
    // The model never saw the task Gus cannot open.
    expect(model.prompts.length).toBe(before)
  })

  test("it stops, and says so, once the person may no longer change the project's settings", async () => {
    const team = await project("TEA")
    await task(team.board, "Team task")
    await json(await digestSwitch(ana.cookie, team.id, { enabled: true }))
    await server.db.superuser`
      update workspace_members set role = 'member' where user_id = ${ana.person.userId}`
    try {
      await runJob("digest", { projectId: team.id })
      expect(await digestPosts(team.channel)).toEqual([])
      expect(
        await json(await server.fetch("GET", `${BASE}/projects/${team.id}/digest`, ana.cookie)),
      ).toMatchObject({ enabled: false })
      expect(await notified(ana.person.userId, "weekly digest")).toBe(true)
      // The delegation it posted with ended with it.
      const delegations = await json<Array<{ revokedAt: string | null; purpose: string }>>(
        await server.fetch("GET", "/api/delegations", ana.cookie),
      )
      expect(delegations.find((one) => one.purpose === "Weekly digest of TEA")?.revokedAt).not.toBe(
        null,
      )
    } finally {
      await server.db.superuser`
        update workspace_members set role = 'admin' where user_id = ${ana.person.userId}`
    }
  })

  test("it stops, and says so, once the person revokes the delegation; turned off it stops quietly", async () => {
    const ops = await project("OPZ")
    await json(await digestSwitch(ana.cookie, ops.id, { enabled: true }))
    const delegations = await json<Array<{ id: string; purpose: string; revokedAt: unknown }>>(
      await server.fetch("GET", "/api/delegations", ana.cookie),
    )
    const given = delegations.find(
      (one) => one.purpose === "Weekly digest of OPZ" && !one.revokedAt,
    )
    expect(
      (await server.fetch("POST", `/api/delegations/${given!.id}/revoke`, ana.cookie)).status,
    ).toBeLessThan(300)
    await eventually(async () =>
      (
        await json<{ enabled: boolean }>(
          await server.fetch("GET", `${BASE}/projects/${ops.id}/digest`, ana.cookie),
        )
      ).enabled
        ? undefined
        : true,
    )
    await eventually(async () =>
      (await notified(ana.person.userId, "You revoked")) ? true : undefined,
    )

    await json(await digestSwitch(ana.cookie, ops.id, { enabled: true }))
    expect(await json(await digestSwitch(ana.cookie, ops.id, { enabled: false }))).toEqual({
      enabled: false,
      channelId: null,
      enabledBy: null,
    })
  })
})

describe("doc upkeep", () => {
  let upk: TestProject
  let deadline: TaskId

  beforeAll(async () => {
    upk = await project("UPK")
    deadline = await task(upk.board, "Sprint 12 deadline")
  })

  test("it is the person's to turn on; a change to a linked task reviews the doc once", async () => {
    expect(
      await json(await server.fetch("PUT", `${BASE}/upkeep`, mia.cookie, { enabled: true })),
    ).toEqual({ enabled: true })
    expect(await json(await server.fetch("GET", `${BASE}/upkeep`, mia.cookie))).toEqual({
      enabled: true,
    })
    const plan = await doc(
      mia.person,
      "Release plan",
      `Sprint 12 is due Friday.\n\nThe launch follows on Tuesday.\n\nSee ${taskLink("upk#1", deadline)}.`,
    )
    const [link] = await server.db.superuser`
      select 1 from "references" where source_id = ${plan} and target_id = ${deadline}`
    expect(link).toBeDefined()

    // Two changes in a row: one review.
    await as(server.owner)(updateTask.execute({ taskId: deadline, title: "Sprint 12 deadline!" }))
    await as(server.owner)(updateTask.execute({ taskId: deadline, title: "Sprint 12 deadline" }))
    model.script.push({
      text: JSON.stringify({
        findings: [
          {
            quote: "Sprint 12 is due Friday",
            replacement: "Sprint 12 is due Monday",
            reason: "The linked task moved the deadline to Monday.",
          },
          {
            quote: "The launch follows on Tuesday",
            replacement: "The launch follows on Wednesday",
            reason: "The launch moves with the deadline.",
          },
          { quote: "Not in the doc", replacement: "x", reason: "Made up." },
        ],
      }),
    })
    const before = model.prompts.length
    expect(await runReviews(plan)).toBe(1)
    expect(model.prompts.length).toBe(before + 1)
    expect(model.prompts.at(-1)).toContain("Sprint 12 deadline")

    // Each suggestion shows in the doc as the assistant's comment for Mia; nothing changed yet.
    const shown = await comments(plan)
    expect(shown).toHaveLength(2)
    for (const comment of shown) {
      expect(comment).toMatchObject({
        author_id: mia.person.userId,
        assisted_by: "assistant",
        resolved: false,
      })
    }
    const proposals = await upkeepProposals(mia.cookie)
    expect(proposals).toHaveLength(2)

    // Accepting one makes the edit as Mia, in that paragraph, and resolves its comment.
    const [first, second] = proposals.toReversed()
    expect(
      (await server.fetch("POST", `${BASE}/proposals/${first!.id}/accept`, mia.cookie)).status,
    ).toBe(200)
    const [content] = await server.db.superuser<Array<{ content_text: string }>>`
      select content_text from docs where id = ${plan}`
    expect(content?.content_text).toContain("Sprint 12 is due Monday.")
    expect((await comments(plan)).filter((comment) => comment.resolved)).toHaveLength(1)

    // The other paragraph changed since: refused, and its proposal waits.
    await as(mia.person)(
      applyDocEdit.execute({
        docId: plan,
        markdown: `Sprint 12 is due Monday.\n\nThe launch follows soon.\n\nSee ${taskLink("upk#1", deadline)}.`,
      }),
    )
    const refused = await server.fetch("POST", `${BASE}/proposals/${second!.id}/accept`, mia.cookie)
    expect(refused.status).toBe(409)
    expect((await upkeepProposals(mia.cookie)).map((proposal) => proposal.id)).toEqual([second!.id])
  })

  test("a passage already suggested is not suggested again, and a doc of someone else's is not reviewed", async () => {
    const theirs = await doc(
      server.owner,
      "Owner plan",
      `Sprint 12 is due Friday. See ${taskLink("upk#1", deadline)}.`,
    )
    const mine = await doc(
      mia.person,
      "Mia plan",
      `Sprint 12 is due Friday. See ${taskLink("upk#1", deadline)}.`,
    )
    await as(server.owner)(updateTask.execute({ taskId: deadline, title: "Sprint 12 deadline?" }))
    const finding = {
      quote: "Sprint 12 is due Friday",
      replacement: "Sprint 12 is due Monday",
      reason: "Moved.",
    }
    model.script.push({ text: JSON.stringify({ findings: [finding] }) })
    const before = model.prompts.length
    await runReviews(mine)
    expect(model.prompts.length).toBe(before + 1)
    expect(await comments(mine)).toHaveLength(1)
    // The owner has no upkeep on: their doc is not reviewed for Mia.
    expect(await comments(theirs)).toHaveLength(0)

    await as(server.owner)(updateTask.execute({ taskId: deadline, title: "Sprint 12 deadline" }))
    model.script.push({ text: JSON.stringify({ findings: [finding] }) })
    await runReviews(mine)
    expect(await comments(mine)).toHaveLength(1)
  })

  test("a passage across paragraphs stays a comment, never an edit", async () => {
    const span = await doc(
      mia.person,
      "Span plan",
      `Sprint 12 is due Friday.\n\nThe launch follows on Tuesday. See ${taskLink("upk#1", deadline)}.`,
    )
    const pending = (await upkeepProposals(mia.cookie)).length
    await as(server.owner)(updateTask.execute({ taskId: deadline, title: "Sprint 12 deadline." }))
    model.script.push({
      text: JSON.stringify({
        findings: [
          {
            quote: "due Friday. The launch",
            replacement: "due Monday. The launch",
            reason: "The deadline moved.",
          },
        ],
      }),
    })
    await runReviews(span)
    const shown = await comments(span)
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({ assisted_by: "assistant", resolved: false })
    expect(await upkeepProposals(mia.cookie)).toHaveLength(pending)
  })

  test("a source a reader of the doc cannot read is never sent to the model", async () => {
    const quiet = await project("QUI", "restricted")
    const hidden = await task(quiet.board, "Quiet deadline")
    expect(
      await json(
        await server.fetch("PUT", `${BASE}/upkeep`, server.ownerCookie, { enabled: true }),
      ),
    ).toEqual({ enabled: true })
    // Mia reads the doc, not the task it links to.
    const shared = await doc(
      server.owner,
      "Shared plan",
      `Sprint 12 is due Friday. See ${taskLink("qui#1", hidden)}.`,
    )
    await as(server.owner)(updateTask.execute({ taskId: hidden, title: "Quiet deadline moved" }))
    const before = model.prompts.length
    await runReviews(shared)
    expect(model.prompts.length).toBe(before)
    expect(await comments(shared)).toHaveLength(0)
  })

  test("turned off, its delegation ends and nothing is reviewed", async () => {
    expect(
      await json(
        await server.fetch("PUT", `${BASE}/upkeep`, server.ownerCookie, { enabled: false }),
      ),
    ).toEqual({ enabled: false })
    const delegations = await json<Array<{ purpose: string; revokedAt: string | null }>>(
      await server.fetch("GET", "/api/delegations", server.ownerCookie),
    )
    expect(
      delegations.filter((one) => one.purpose === "Doc upkeep" && one.revokedAt === null),
    ).toEqual([])
  })
})

describe("linking unlinked mentions", () => {
  test("proposes the mentions the model keeps among docs the person may edit; accepting links one", async () => {
    const target = await doc(server.owner, "Quokka handbook", "How we work.")
    const source = await doc(server.owner, "Onboarding", "Read the Quokka handbook first.")
    const other = await doc(
      server.owner,
      "Zoo notes",
      "The Quokka handbook of the zoo is unrelated.",
    )
    model.script.push({
      text: JSON.stringify({ summary: "One mention means this doc.", keep: [1] }),
    })
    const answer = await json<{ text: string; proposals: Array<string> }>(
      await server.fetch("POST", `${BASE}/actions`, mia.cookie, {
        surface: "editor",
        action: "link_mentions",
        docId: target,
      }),
    )
    expect(answer.text).toBe("One mention means this doc.")
    expect(answer.proposals).toHaveLength(1)
    expect(
      (await server.fetch("POST", `${BASE}/proposals/${answer.proposals[0]}/accept`, mia.cookie))
        .status,
    ).toBe(200)
    const linked = await server.db.superuser<Array<{ source_id: string }>>`
      select source_id from "references" where target_id = ${target}`
    expect(linked.map((row) => row.source_id)).toHaveLength(1)
    expect([source, other]).toContain(linked[0]!.source_id as DocId)
  })

  test("a doc the person cannot read is not found, and the model is never called", async () => {
    const secret = await doc(server.owner, "Secret handbook", "Owner only.")
    await as(server.owner)(setDocRestricted.execute({ docId: secret, restricted: true }))
    const before = model.prompts.length
    const response = await server.fetch("POST", `${BASE}/actions`, mia.cookie, {
      surface: "editor",
      action: "link_mentions",
      docId: secret,
    })
    expect(response.status).toBe(404)
    expect(model.prompts.length).toBe(before)
  })
})
