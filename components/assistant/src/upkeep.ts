/**
 * Doc upkeep. A person turns it on for themselves, giving the assistant a delegation. When a task
 * or message that one of their docs links to changes, that doc is reviewed once things are quiet
 * for a minute (one job per doc): the model reads the doc against the sources it links to and
 * names exact passages that are now out of date. Each becomes a comment on that passage, written by
 * the assistant for them so it shows in the doc as a suggestion; one in a paragraph with an id is
 * also proposed to them as an edit of that paragraph, which they make once they accept it and
 * which then resolves the comment. A doc is reviewed for the person who answers for it (its last
 * editor, else its owner), only while they have upkeep on.
 *
 * Core's rules hold: the sources are what they may read that every reader of the doc may read too,
 * so a suggestion never reveals a source; a quote is an exact passage of the doc in one run of
 * text, at most five per review, never one already suggested on that doc.
 */
import type { Person, ServerHost } from "@audit/component-sdk/server"
import { Schema } from "effect"
import type { Access } from "./access.ts"
import type { Conversations } from "./conversations.ts"
import { generateFor, jsonOf } from "./generate.ts"
import { messageOf } from "./http.ts"
import type { Models } from "./models.ts"
import type { Proposals } from "./proposals.ts"
import type { Toolbox } from "./toolbox.ts"
import { UPKEEP_TOOL } from "./workspace-tools.ts"

/** Quiet period before a doc is reviewed after a linked source changed. */
export const UPKEEP_DEBOUNCE_MS = 60_000

export const UPKEEP_JOB = "doc_upkeep"

/** Most suggestions one review may make. */
const MAX_FINDINGS = 5
/** Characters of the doc's text sent to the model. */
const PROMPT_LIMIT = 20_000
/** Characters of each source's text sent to the model. */
const SOURCE_LIMIT = 2_000
const MAX_SOURCES = 10

const Findings = Schema.Struct({
  findings: Schema.Array(
    Schema.Struct({ quote: Schema.String, replacement: Schema.String, reason: Schema.String }),
  ),
})

export interface Upkeep {
  /** Whether the person has upkeep on. */
  readonly enabled: (userId: string) => Promise<boolean>
  /** Turns it on (with a delegation) or off for the person of the request. */
  readonly set: (person: Person, enabled: boolean) => Promise<boolean>
  /** A source changed: queues a review of each doc that links to it, for whoever has it on. */
  readonly schedule: (sourceId: string) => Promise<void>
  /** Reviews one doc for `userId`. */
  readonly review: (docId: string, userId: string) => Promise<void>
  /** A delegation was revoked: upkeep stops for its person. */
  readonly revoked: (delegationId: string) => Promise<void>
}

const promptOf = (
  docText: string,
  sources: ReadonlyArray<{ readonly title: string; readonly text: string }>,
) =>
  [
    "You review a document against the linked items it cites. Propose at most " +
      `${MAX_FINDINGS} edits where the document is now out of date with a source.`,
    "Each `quote` must be an exact, contiguous excerpt of the document text, inside one sentence.",
    "Return an empty list when nothing is out of date. Do not invent facts.",
    'Respond with JSON only: {"findings": [{"quote": string, "replacement": string, "reason": string}]}.',
    "",
    "<document>",
    docText.slice(0, PROMPT_LIMIT),
    "</document>",
    "",
    ...sources.map(
      (source) => `<source title="${source.title}">${source.text.slice(0, SOURCE_LIMIT)}</source>`,
    ),
  ].join("\n")

export const createUpkeep = (deps: {
  readonly host: ServerHost
  readonly access: Access
  readonly models: Models
  readonly conversations: Conversations
  readonly proposals: Proposals
  readonly toolbox: Toolbox
}): Upkeep => {
  const { host } = deps

  const delegationOf = async (userId: string) =>
    (
      await host.db.query<{ delegation_id: string }>(
        "select delegation_id from ai_upkeep where user_id = $1",
        [userId],
      )
    )[0]?.delegation_id

  const set: Upkeep["set"] = async (person, enabled) => {
    const before = await delegationOf(person.userId)
    if (enabled && before !== undefined) return true
    if (enabled) {
      const delegationId = await host.delegations.grant(person, "Doc upkeep")
      await host.db.query(
        `insert into ai_upkeep (user_id, delegation_id) values ($1, $2)
         on conflict (user_id) do update set delegation_id = $2, created_at = now()`,
        [person.userId, delegationId],
      )
      return true
    }
    if (before !== undefined) {
      await host.db.query("delete from ai_upkeep where user_id = $1", [person.userId])
      await host.delegations.revoke(before)
    }
    return false
  }

  const schedule: Upkeep["schedule"] = async (sourceId) => {
    const people = await host.db.query<{ user_id: string }>("select user_id from ai_upkeep")
    for (const { user_id: userId } of people) {
      const linking = new Set(
        (await host.references.to(userId, [sourceId])).map((reference) => reference.sourceId),
      )
      for (const docId of linking) {
        if ((await host.docs.get(userId, docId)) === null) continue
        await host.jobs.enqueue(
          UPKEEP_JOB,
          { docId, userId },
          {
            singletonKey: `doc_upkeep:${docId}:${userId}`,
            startAfter: new Date(Date.now() + UPKEEP_DEBOUNCE_MS),
          },
        )
      }
    }
  }

  /** What the doc links to that the person and every reader of the doc may read. */
  const sourcesOf = async (docId: string, userId: string) => {
    const targets = [
      ...new Set(
        (await host.references.from(userId, [docId])).flatMap((reference) =>
          reference.targetId === null || reference.targetId === docId ? [] : [reference.targetId],
        ),
      ),
    ]
    if (targets.length === 0) return []
    const shared = await host.items.sharedWithReadersOf(docId, targets)
    if (shared.length === 0) return []
    return (await host.items.textFor(userId, shared))
      .slice(0, MAX_SOURCES)
      .map((item) => ({ title: item.title, text: item.text }))
  }

  const review: Upkeep["review"] = async (docId, userId) => {
    const delegationId = await delegationOf(userId)
    if (delegationId === undefined) return
    let person: Person
    try {
      person = await host.delegations.use(delegationId)
    } catch (error) {
      // Revoked, or the person left: their upkeep ends.
      host.log.info("Doc upkeep stopped", { userId, reason: messageOf(error) })
      await host.db.query("delete from ai_upkeep where user_id = $1 and delegation_id = $2", [
        userId,
        delegationId,
      ])
      return
    }
    const doc = await host.docs.content(userId, docId)
    if (doc === null || doc.author !== userId) return
    const sources = await sourcesOf(docId, userId)
    if (sources.length === 0) return
    let answer: string | null
    try {
      const allowed = await deps.access.allow(userId, "doc_upkeep")
      answer = await generateFor(
        deps,
        userId,
        "doc_upkeep",
        allowed,
        promptOf(doc.text, sources),
        "Review the document.",
      )
    } catch (error) {
      host.log.info("Doc upkeep skipped", { docId, reason: messageOf(error) })
      return
    }
    const decoded = Schema.decodeUnknownOption(Findings)(jsonOf(answer ?? ""))
    if (decoded._tag === "None") return
    const suggested = new Set(
      (
        await host.db.query<{ quote: string }>(
          "select quote from ai_upkeep_suggestions where doc_id = $1",
          [docId],
        )
      ).map((row) => row.quote),
    )
    const tool = await deps.toolbox.find(UPKEEP_TOOL)
    let conversationId: string | null = null
    let made = 0
    for (const finding of decoded.value.findings) {
      if (made === MAX_FINDINGS) break
      const quote = finding.quote
      if (quote.trim() === "" || suggested.has(quote)) continue
      // A passage in one paragraph with an id can be edited there; any other exact passage stays
      // a comment.
      const paragraph = await host.docs.paragraph(userId, docId, quote)
      if (paragraph === null && !doc.text.includes(quote)) continue
      suggested.add(quote)
      made += 1
      const comment = await host.docs.comment(person.assistant(), docId, {
        markdown: `${finding.reason}\n\nSuggested: ${finding.replacement}`,
        quote,
      })
      await host.db.query(
        `insert into ai_upkeep_suggestions (doc_id, quote, comment_id) values ($1, $2, $3)
         on conflict do nothing`,
        [docId, quote, comment.id],
      )
      if (paragraph === null || tool === undefined) continue
      conversationId ??= (
        await deps.conversations.create(userId, { title: `Doc upkeep: ${doc.title}` })
      ).id
      await deps.proposals.propose(person, {
        tool,
        conversationId,
        input: {
          docId,
          blockId: paragraph.blockId,
          blockHash: paragraph.blockHash,
          quote,
          replacement: finding.replacement,
          commentId: comment.id,
        },
        preview: {
          summary: `Update a paragraph of "${doc.title}"`,
          fields: [
            { label: "Document", value: doc.title },
            { label: "Reason", value: finding.reason },
          ],
          diff: {
            before: paragraph.text,
            after: paragraph.text.replace(quote, () => finding.replacement),
          },
        },
        subjects: [docId],
      })
    }
  }

  const revoked: Upkeep["revoked"] = async (delegationId) => {
    await host.db.query("delete from ai_upkeep where delegation_id = $1", [delegationId])
  }

  return {
    enabled: async (userId) => (await delegationOf(userId)) !== undefined,
    set,
    schedule,
    review,
    revoked,
  }
}
