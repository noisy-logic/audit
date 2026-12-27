/**
 * Changes the assistant proposed. Nothing is made until the person accepts; then, in this order,
 * the assistant checks again that AI is there for them, that they may still read what the proposal
 * touches and that the tool is still offered, and only then the tool makes the change: as
 * `person.assistant()`, or with the person's own handle for a tool whose change is theirs to make
 * (`acceptedAs: "person"`). The implementer's host checks their rights on the items at that
 * moment; a change it refuses is not made and the proposal stays pending, as it was. A proposal
 * of an auto-approvable tool the person named in their preferences is made at once as the
 * assistant; any other tells the person in their inbox. A proposal waits a day, then expires.
 */
import type { Person, ServerHost } from "@audit/component-sdk/server"
import type { Access } from "./access.ts"
import { isUuid } from "./config.ts"
import { messageOf, notFound, Refused, refusalOf } from "./http.ts"
import type { Toolbox, ToolEntry } from "./toolbox.ts"

const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000

export type ProposalStatus = "pending" | "approved" | "rejected" | "expired" | "failed"

/** What the person is shown of a proposal. */
export interface ProposalPreview {
  readonly summary: string
  readonly fields: ReadonlyArray<{ readonly label: string; readonly value: string }>
  readonly diff?: { readonly before: string; readonly after: string }
}

export interface Proposal {
  readonly id: string
  readonly conversationId: string | null
  readonly command: string
  /** What the person is shown; hidden once they may no longer read what it touches. */
  readonly preview: ProposalPreview
  readonly status: ProposalStatus
  readonly result: unknown
  readonly expiresAt: Date
  readonly decidedAt: Date | null
  readonly createdAt: Date
}

/** A proposal just made: pending, or decided at once when the person auto-approves its tool. */
export interface Proposed {
  readonly proposalId: string
  readonly status: "pending" | "approved" | "failed"
  readonly result: unknown
}

/** The proposals the assistant stores, and how the person decides them. */
export interface Proposals {
  /**
   * Stores a proposal of `tool` for `person`. When the tool is auto-approvable and the person
   * named it in their preferences, it is made at once as `person.assistant()`; otherwise the
   * person is told in their inbox.
   */
  readonly propose: (
    person: Person,
    entry: {
      readonly tool: ToolEntry
      readonly conversationId: string | null
      readonly input: unknown
      readonly preview: ProposalPreview
      readonly subjects: ReadonlyArray<string>
    },
  ) => Promise<Proposed>
  /** The person's latest 100, newest first, by status or conversation when given. */
  readonly list: (
    userId: string,
    filter: { readonly status: ProposalStatus | null; readonly conversationId: string | null },
  ) => Promise<ReadonlyArray<Proposal>>
  /** Accepts one as `person` (the request's handle); see the module's order of checks. */
  readonly accept: (person: Person, proposalId: string) => Promise<Proposal>
  readonly reject: (userId: string, proposalId: string) => Promise<Proposal>
  /** Marks pending proposals past their day as expired; how many. */
  readonly expire: () => Promise<number>
}

interface Row {
  readonly id: string
  readonly user_id: string
  readonly conversation_id: string | null
  readonly command: string
  readonly input: unknown
  readonly preview: ProposalPreview
  readonly status: ProposalStatus
  readonly result: unknown
  readonly subjects: ReadonlyArray<string>
  readonly expires_at: Date
  readonly decided_at: Date | null
  readonly created_at: Date
}

export const HIDDEN_PREVIEW: ProposalPreview = {
  summary: "Hidden: you no longer have access to an item this proposal touches.",
  fields: [],
}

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

/** What an accepted proposal made, as its `result` is stored. */
const applied = (made: { readonly output: unknown; readonly itemIds: ReadonlyArray<string> }) =>
  JSON.stringify({ output: made.output ?? null, itemIds: made.itemIds })

const pending = (row: Pick<Row, "status" | "expires_at">) => {
  if (row.status !== "pending" || row.expires_at.getTime() <= Date.now()) {
    throw new Refused(409, "conflict", "This proposal was already decided or has expired")
  }
}

export const createProposals = (
  host: ServerHost,
  access: Access,
  toolbox: Toolbox,
  autoApproved: (userId: string) => Promise<ReadonlyArray<string>>,
): Proposals => {
  const readableAll = async (userId: string, ids: ReadonlyArray<string>) =>
    ids.length === 0 || (await host.items.readable(userId, ids)).length === new Set(ids).size

  const ownRow = async (userId: string, proposalId: string) => {
    if (!isUuid(proposalId)) throw notFound()
    const [row] = await host.db.query<Row>(
      "select * from ai_proposals where id = $1 and user_id = $2",
      [proposalId, userId],
    )
    if (row === undefined) throw notFound()
    return row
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

  const propose: Proposals["propose"] = async (person, entry) => {
    const userId = person.userId
    const id = crypto.randomUUID()
    const subjects = [...new Set(entry.subjects)]
    await host.db.query(
      `insert into ai_proposals (id, user_id, conversation_id, command, input, preview, subjects,
         expires_at) values ($1, $2, $3, $4, $5::text::jsonb, $6::text::jsonb, $7::uuid[], $8)`,
      [
        id,
        userId,
        entry.conversationId,
        entry.tool.fullName,
        JSON.stringify(entry.input ?? {}),
        JSON.stringify(entry.preview),
        subjects,
        new Date(Date.now() + PROPOSAL_TTL_MS),
      ],
    )
    if (entry.tool.autoApprovable && (await autoApproved(userId)).includes(entry.tool.fullName)) {
      // Made now, as the assistant: its shorter list of commands still holds.
      try {
        const made = await entry.tool.provider.apply(
          entry.tool.name,
          person.assistant(),
          entry.input,
        )
        await decide(id, "approved", JSON.parse(applied(made)))
        return { proposalId: id, status: "approved", result: { output: made.output ?? null } }
      } catch (error) {
        const failure = { error: messageOf(error) }
        await decide(id, "failed", failure)
        return { proposalId: id, status: "failed", result: failure }
      }
    }
    await host.notifications.send({
      userId,
      kind: "proposal",
      title: entry.preview.summary.slice(0, 200),
      path: `/proposals/${id}`,
      groupKey: `proposal:${id}`,
      ...(subjects[0] === undefined ? {} : { itemId: subjects[0] }),
    })
    return { proposalId: id, status: "pending", result: null }
  }

  const list: Proposals["list"] = async (userId, filter) => {
    const rows = await host.db.query<Row>(
      `select * from ai_proposals where user_id = $1 and ($2::text is null or status = $2)
         and ($3::uuid is null or conversation_id = $3)
       order by created_at desc limit 100`,
      [
        userId,
        filter.status,
        filter.conversationId !== null && isUuid(filter.conversationId)
          ? filter.conversationId
          : null,
      ],
    )
    const asked = [...new Set(rows.flatMap((row) => row.subjects))]
    const readable = new Set(asked.length === 0 ? [] : await host.items.readable(userId, asked))
    return rows.map((row) =>
      viewOf(
        row,
        row.subjects.every((subject) => readable.has(subject)),
      ),
    )
  }

  const accept: Proposals["accept"] = async (person, proposalId) => {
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
      const made = await tool.provider.apply(
        tool.name,
        tool.acceptedAs === "person" ? person : person.assistant(),
        row.input,
      )
      await host.db.query("update ai_proposals set result = $2::text::jsonb where id = $1", [
        proposalId,
        applied(made),
      ])
    } catch (error) {
      // Nothing was made: the proposal waits again, and the refusal reaches the person.
      await host.db.query(
        "update ai_proposals set status = 'pending', result = null, decided_at = null where id = $1",
        [proposalId],
      )
      throw refusalOf(error) ?? error
    }
    return viewOf(await ownRow(userId, proposalId), true)
  }

  const reject: Proposals["reject"] = async (userId, proposalId) => {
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

  return { propose, list, accept, reject, expire }
}
