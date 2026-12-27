import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createDoc, grantDocAccess, setDocRestricted } from "@audit/application/docs/commands"
import { loadDocState, saveDocContent } from "@audit/application/docs/content"
import { linkUnlinkedMention, unlinkedMentions } from "@audit/application/docs/unlinked"
import { backlinks } from "@audit/application/references"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { jsonToState } from "@audit/editor/ydoc"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, exitAs, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { Cause, Exit } from "effect"

let database: TestDatabase
let owner: Person
let member: Person

const spaceId = WORKSPACE_SPACE_ID as EntityId

const newDoc = (person: Person, title: string, parentId: EntityId = spaceId) =>
  runAs(
    database,
    person.actor,
  )(createDoc.execute({ parentId, title })).then((doc) => doc.id as DocId)

const save = (person: Person, docId: DocId, content: ReadonlyArray<JsonNode>) =>
  runAs(
    database,
    person.actor,
  )(saveDocContent.execute({ docId, ydocState: jsonToState({ type: "doc", content }) }))

const text = (value: string): JsonNode => ({ type: "text", text: value })
const paragraph = (...content: ReadonlyArray<JsonNode>): JsonNode => ({
  type: "paragraph",
  content,
})
const link = (targetId: string, title: string, targetType = "doc"): JsonNode => ({
  type: "wikilink",
  attrs: { targetType, targetId, anchor: null, alias: null, title },
})

const restrict = (docId: DocId) =>
  runAs(database, owner.actor)(setDocRestricted.execute({ docId, restricted: true }))

const failureTag = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  member = await addPerson(database, owner, "Mia", "member")
})

afterAll(() => database.drop())

describe("unlinked mentions", () => {
  test("lists docs naming the title or an alias, not linking it, visible to the viewer", async () => {
    const target = await newDoc(owner, "Pricing model")
    await database.superuser`update docs set aliases = '{"Tariffs"}' where id = ${target}`
    const plain = await newDoc(owner, "Sales notes")
    const viaAlias = await newDoc(owner, "Finance notes")
    const linked = await newDoc(owner, "Already linked")
    const inCode = await newDoc(owner, "Code only")
    const partial = await newDoc(owner, "Partial word")
    const secret = await newDoc(owner, "Secret notes")
    const readOnly = await newDoc(owner, "Read only notes")
    await save(owner, plain, [paragraph(text("We revised the pricing model last week."))])
    await save(owner, viaAlias, [paragraph(text("New tariffs apply."))])
    await save(owner, linked, [
      paragraph(text("Pricing model is in "), link(target, "Pricing model")),
    ])
    await save(owner, inCode, [
      { type: "codeBlock", attrs: { language: null }, content: [text("pricing model")] },
      paragraph(text("x "), { type: "text", text: "pricing model", marks: [{ type: "code" }] }),
    ])
    await save(owner, partial, [paragraph(text("pricing modeling is hard"))])
    await save(owner, secret, [paragraph(text("The Pricing model leaks."))])
    await save(owner, readOnly, [paragraph(text("See pricing model."))])
    await restrict(secret)
    await restrict(readOnly)
    await runAs(
      database,
      owner.actor,
    )(
      grantDocAccess.execute({
        docId: readOnly,
        principalType: "user",
        principalId: member.userId,
        role: "viewer",
      }),
    )

    const hits = await runAs(database, member.actor)(unlinkedMentions(target))
    const bySource = new Map(hits.map((hit) => [hit.sourceId, hit]))
    expect([...bySource.keys()].toSorted()).toEqual([plain, viaAlias, readOnly].toSorted())
    expect(bySource.get(plain)).toMatchObject({
      text: "pricing model",
      snippet: "We revised the pricing model last week.",
      count: 1,
      canLink: true,
    })
    expect(bySource.get(viaAlias)?.text).toBe("tariffs")
    expect(bySource.get(readOnly)?.canLink).toBe(false)
    expect(JSON.stringify(hits)).not.toContain(secret)
    expect(JSON.stringify(hits)).not.toContain("leaks")

    const ownerHits = await runAs(database, owner.actor)(unlinkedMentions(target))
    expect(ownerHits.map((hit) => hit.sourceId)).toContain(secret)
  })

  test("a doc the viewer cannot see has no unlinked mentions, like a missing one", async () => {
    const hidden = await newDoc(owner, "Hidden target")
    await restrict(hidden)
    const exit = await exitAs(database, member.actor)(unlinkedMentions(hidden))
    expect(failureTag(exit)).toMatchObject({ _tag: "NotFound", entity: "doc" })
  })

  test("linking turns the first occurrence into a wikilink, recorded on the source", async () => {
    const target = await newDoc(owner, "Launch checklist")
    const source = await newDoc(member, "Weekly sync")
    await save(member, source, [
      paragraph(
        { type: "text", text: "Review the ", marks: [{ type: "bold" }] },
        text("launch checklist today, then the Launch checklist again."),
      ),
    ])

    await runAs(
      database,
      member.actor,
    )(linkUnlinkedMention.execute({ docId: target, sourceId: source }))

    const state = await runAs(database, member.actor)(loadDocState(source))
    expect((state.content as JsonNode).content?.[0]?.content).toEqual([
      { type: "text", text: "Review the ", marks: [{ type: "bold" }] },
      {
        type: "wikilink",
        attrs: {
          targetType: "doc",
          targetId: target,
          anchor: null,
          alias: "launch checklist",
          title: "Launch checklist",
        },
      },
      { type: "text", text: " today, then the Launch checklist again." },
    ])
    const groups = await runAs(database, member.actor)(backlinks(target as EntityId))
    expect(groups.flatMap((group) => group.items.map((item) => item.sourceId))).toEqual([source])
    const trail = await database.superuser<{ action: string; target: string | null }[]>`
      select action, meta->'details'->>'targetId' as target from trail_events
      where entity_id = ${source} and action = 'doc.mention_linked'`
    expect(trail).toHaveLength(1)
    expect(trail[0]?.target).toBe(target)
    // The source now links the target, so it is no longer an unlinked mention.
    const after = await runAs(database, member.actor)(unlinkedMentions(target))
    expect(after.map((hit) => hit.sourceId)).not.toContain(source)
  })

  test("linking needs edit rights on the source and sight of the target", async () => {
    const target = await newDoc(owner, "Hidden roadmap")
    const source = await newDoc(owner, "Public notes")
    await save(owner, source, [paragraph(text("The hidden roadmap is secret."))])
    await restrict(target)
    const hiddenTarget = await exitAs(
      database,
      member.actor,
    )(linkUnlinkedMention.execute({ docId: target, sourceId: source }))
    expect(failureTag(hiddenTarget)).toMatchObject({ _tag: "NotFound" })

    const visible = await newDoc(owner, "Visible roadmap")
    const viewerOnly = await newDoc(owner, "Viewer only")
    await save(owner, viewerOnly, [paragraph(text("The visible roadmap."))])
    await restrict(viewerOnly)
    await runAs(
      database,
      owner.actor,
    )(
      grantDocAccess.execute({
        docId: viewerOnly,
        principalType: "user",
        principalId: member.userId,
        role: "viewer",
      }),
    )
    const forbidden = await exitAs(
      database,
      member.actor,
    )(linkUnlinkedMention.execute({ docId: visible, sourceId: viewerOnly }))
    expect(failureTag(forbidden)).toMatchObject({ _tag: "Forbidden" })

    const nothingLeft = await exitAs(
      database,
      owner.actor,
    )(linkUnlinkedMention.execute({ docId: visible, sourceId: source }))
    expect(failureTag(nothingLeft)).toMatchObject({ _tag: "Conflict" })
  })
})
