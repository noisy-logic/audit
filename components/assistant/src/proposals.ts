/**
 * Changes the assistant proposed. Nothing is made until the person accepts; then, in this order,
 * the assistant checks again that AI is there for them, that they may still read what the proposal
 * touches and that the tool is still offered, and only then the tool makes the change as
 * `person.assistant()`, whose host checks their rights on the items at that moment. A proposal
 * waits a day, then expires.
 */
import type { Person, ServerHost } from "@audit/component-sdk/server"
import type { Access } from "./access.ts"
import { isUuid } from "./config.ts"
import { forbidden, messageOf, notFound, Refused } from "./http.ts"
import type { Toolbox } from "./toolbox.ts"

const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000

export type ProposalStatus = "pending" | "approved" | "rejected" | "expired" | "failed"

export interface Proposal {
  readonly id: string
  readonly conversationId: string | null
  readonly command: string
  /** What the person is shown; hidden once they may no longer read what it touches. */
  readonly preview: unknown
  readonly status: ProposalStatus
  readonly result: unknown
  readonly expiresAt: Date
  readonly decidedAt: Date | null
  readonly createdAt: Date
}

interface Row {
  readonly id: string
  readonly user_id: string
  readonly conversation_id: string | null
  readonly command: string
  readonly input: unknown
  readonly preview: unknown
  readonly status: ProposalStatus
  readonly result: unknown
  readonly subjects: ReadonlyArray<string>
  readonly expires_at: Date
  readonly decided_at: Date | null
  readonly created_at: Date
}

export const HIDDEN_PREVIEW = {
  summary: "Hidden: you no longer have access to an item this proposal touches.",
  fields: [],
} as const

const viewOf = (row: Row, readable: boolean): Proposal => ({
  id: row.id,
  conversationId: row.conversation_id,
  command: row.command,
  preview: readable ? row.preview : HIDDEN_PREVIEW,
  status: row.status,
  result: readable ? row.result : null,
  expiresAt: row.expires_at,
  decidedAt: row.decided_at,
  createdAt: row.created_at,
})

export const createProposals = (host: ServerHost, access: Access, toolbox: Toolbox) => {
  const readableAll = async (userId: string, ids: ReadonlyArray<string>) =>
    ids.length === 0 || (await host.items.readable(userId, ids)).length === new Set(ids).size

  const create = async (entry: {
    readonly userId: string
    readonly conversationId: string | null
    readonly command: string
    readonly input: unknown
    readonly preview: unknown
    readonly subjects: ReadonlyArray<string>
  }) => {
    const id = crypto.randomUUID()
    await host.db.query(
      `insert into ai_proposals (id, user_id, conversation_id, command, input, preview, subjects,
         expires_at) values ($1, $2, $3, $4, $5::text::jsonb, $6::text::jsonb, $7::uuid[], $8)`,
      [
        id,
        entry.userId,
        entry.conversationId,
        entry.command,
        JSON.stringify(entry.input ?? {}),
        JSON.stringify(entry.preview ?? {}),
        [...new Set(entry.subjects)],
        new Date(Date.now() + PROPOSAL_TTL_MS),
      ],
    )
    return id
  }

  const ownRow = async (userId: string, proposalId: string) => {
    if (!isUuid(proposalId)) throw notFound()
    const [row] = await host.db.query<Row>(
      "select * from ai_proposals where id = $1 and user_id = $2",
      [proposalId, userId],
    )
    if (row === undefined) throw notFound()
    return row
  }

  const list = async (
    userId: string,
    status: ProposalStatus | null,
  ): Promise<ReadonlyArray<Proposal>> => {
    const rows = await host.db.query<Row>(
      `select * from ai_proposals where user_id = $1 and ($2::text is null or status = $2)
       order by created_at desc limit 100`,
      [userId, status],
    )
    const asked = [...new Set(rows.flatMap((row) => row.subjects))]
    const readable = new Set(asked.length === 0 ? [] : await host.items.readable(userId, asked))
    return rows.map((row) =>
      viewOf(
        row,
        row.subjects.every((id) => readable.has(id)),
      ),
    )
  }

  /** Marks a pending proposal decided; `false` when someone else decided it first. */
  const decide = async (
    proposalId: string,
    status: Exclude<ProposalStatus, "pending">,
    result: unknown,
  ) =>
    (
      await host.db.query<{ id: string }>(
        `update ai_proposals set status = $2, result = $3::text::jsonb, decided_at = now()
         where id = $1 and status = 'pending' and expires_at > now() returning id`,
        [proposalId, status, result === undefined ? null : JSON.stringify(result)],
      )
    ).length === 1

  const pending = (row: Row) => {
    if (row.status !== "pending" || row.expires_at.getTime() <= Date.now()) {
      throw new Refused(409, "conflict", "This proposal was already decided or has expired")
    }
  }

  /** Accepts a proposal as `person` (the request's handle); see the module's order of checks. */
  const accept = async (person: Person, proposalId: string): Promise<Proposal> => {
    const userId = person.userId
    const row = await ownRow(userId, proposalId)
    pending(row)
    await access.allow(userId, "assistant")
    if (!(await readableAll(userId, row.subjects))) throw notFound()
    const tool = await toolbox.find(row.command)
    if (tool === undefined || tool.mode !== "propose") {
      throw new Refused(409, "unavailable", "The tool that made this proposal is no longer there")
    }
    // Claimed first, so a second accept running at the same time makes nothing.
    if (!(await decide(proposalId, "approved", null))) pending({ ...row, status: "approved" })
    try {
      const applied = await tool.provider.apply(tool.name, person.assistant(), row.input)
      await host.db.query("update ai_proposals set result = $2::text::jsonb where id = $1", [
        proposalId,
        JSON.stringify({ output: applied.output ?? null, itemIds: applied.itemIds }),
      ])
    } catch (error) {
      await host.db.query(
        "update ai_proposals set status = 'failed', result = $2::text::jsonb where id = $1",
        [proposalId, JSON.stringify({ error: messageOf(error) })],
      )
      if (error instanceof Refused) throw error
      throw forbidden(`The change was not made: ${messageOf(error)}`)
    }
    return viewOf(await ownRow(userId, proposalId), true)
  }

  const reject = async (userId: string, proposalId: string): Promise<Proposal> => {
    const row = await ownRow(userId, proposalId)
    pending(row)
    if (!(await decide(proposalId, "rejected", null))) pending({ ...row, status: "rejected" })
    return viewOf(await ownRow(userId, proposalId), await readableAll(userId, row.subjects))
  }

  const expire = async () =>
    (
      await host.db.query<{ id: string }>(
        `update ai_proposals set status = 'expired', decided_at = now()
         where status = 'pending' and expires_at <= now() returning id`,
      )
    ).length

  return { create, list, accept, reject, expire }
}

export type Proposals = ReturnType<typeof createProposals>
