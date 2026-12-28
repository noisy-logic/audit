/**
 * Obsidian compatibility end to end: a vault written by hand in Obsidian's style (folders, an
 * attachments folder, aliases, nested tags, properties of every type, callouts, footnotes, embeds of
 * a heading, a block and a sized picture, block references, daily notes, a template, names with
 * special characters and two notes of the same name) imports item by item; its portable export is
 * Obsidian's format, and imports into an empty workspace to the same files. A workspace made here
 * exports names Obsidian accepts and links that tell same-name notes apart.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { createDoc } from "@audit/application/docs/commands"
import { saveDocContent } from "@audit/application/docs/content"
import { openDailyNote } from "@audit/application/docs/daily"
import { createFolder } from "@audit/application/docs/folders"
import { jsonToState } from "@audit/editor/ydoc"
import { exportVault, prepareVaultExport, vaultZip } from "@audit/application/vault/export"
import { getVaultImport, runVaultImport, startVaultImport } from "@audit/application/vault/import"
import { ZipArchive } from "@audit/application/shared/zip"
import { WORKSPACE_SPACE_ID, type MarkdownMode } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { type Person, runAs, setupWorkspace, system } from "@audit/testkit/fixtures"
import { Effect, Stream } from "effect"

const space = WORKSPACE_SPACE_ID as EntityId
const encoder = new TextEncoder()
const decoder = new TextDecoder()

interface Workspace {
  readonly database: TestDatabase
  readonly owner: Person
}
let first: Workspace
let second: Workspace

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
)

/** A vault as Obsidian writes it, by path under its top folder. */
const HAND: Record<string, string | Uint8Array> = {
  "Vault/.obsidian/app.json": `{"attachmentFolderPath":"Attachments"}`,
  "Vault/Attachments/diagram.png": PNG,
  "Vault/Attachments/spec sheet.pdf": "%PDF-1.4\n",
  "Vault/Projects/Plan.md": `---
aliases:
  - Roadmap
tags:
  - planning/q1
status: draft
priority: 2
reviewed: true
due: 2027-01-31
owner: "[[Ana]]"
related:
  - one
  - two
meeting: 2027-01-31T10:30
cssclasses:
  - wide
---
# Goals

Ship the first release. ^goal-1

> [!warning] Mind the gap
> Callout body with **bold**.

A claim that needs a source.[^1]

![[diagram.png|300]]

![[spec sheet.pdf]]

Tags in text: #planning/q1 and #area/eng/web

[^1]: The source.
`,
  "Vault/Projects/Index.md": "Projects index, see [[Plan#Goals|the goals]].\n",
  "Vault/Notes/Index.md": "Notes index, see [[Projects/Index]] and [[Roadmap]].\n",
  "Vault/Notes/Ana.md": "Ana's page.\n",
  "Vault/Notes/Q&A — café (draft).md": `Embeds:

![[Plan#Goals]]

![[Plan#^goal-1]]

Block link: [[Plan#^goal-1]], same-name: [[Notes/Index]].
`,
  "Vault/Daily/2027-01-04.md": `# 2027-01-04

- [ ] Call [[Ana]]
- [x] Read [[Q&A — café (draft)]]
`,
  "Vault/Templates/Daily.md": "# {{date}}\n\n- [ ] \n",
}

const concat = (chunks: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

const zipOf = (database: TestDatabase, files: Readonly<Record<string, string | Uint8Array>>) =>
  database.runtime.runPromise(
    Effect.gen(function* () {
      const archive = yield* ZipArchive
      const chunks = yield* Stream.runCollect(
        archive.write(
          Stream.fromIterable(
            Object.entries(files).map(([path, content]) => ({
              path,
              content: typeof content === "string" ? encoder.encode(content) : content,
              compress: true,
            })),
          ),
        ),
      )
      return concat([...chunks])
    }),
  )

const unzip = (database: TestDatabase, bytes: Uint8Array) =>
  database.runtime.runPromise(
    Effect.gen(function* () {
      const archive = yield* ZipArchive
      const blob = new Blob([bytes])
      const out: Record<string, Uint8Array> = {}
      for (const entry of yield* archive.list(blob, { maxEntries: 1000 })) {
        out[entry.name] = yield* archive.read(blob, entry)
      }
      return out
    }),
  )

const importZip = async (at: Workspace, bytes: Uint8Array) => {
  const started = await runAs(
    at.database,
    at.owner.actor,
  )(startVaultImport.execute({ parentId: space, name: "Vault.zip", content: new Blob([bytes]) }))
  await runAs(at.database, system)(runVaultImport(started.id))
  return runAs(at.database, at.owner.actor)(getVaultImport(started.id))
}

const exportZip = (at: Workspace, rootId: EntityId | undefined, mode: MarkdownMode = "portable") =>
  runAs(
    at.database,
    at.owner.actor,
  )(
    Effect.gen(function* () {
      const vault = yield* prepareVaultExport(rootId, mode)
      yield* exportVault.execute({
        rootId: rootId ?? null,
        mode,
        docs: vault.docs,
        files: vault.files,
      })
      return concat([...(yield* Stream.runCollect(yield* vaultZip(vault)))])
    }),
  )

beforeAll(async () => {
  for (const name of ["first", "second"] as const) {
    const database = await makeTestDatabase()
    const workspace = { database, owner: await setupWorkspace(database) }
    if (name === "first") first = workspace
    else second = workspace
  }
}, 60_000)

afterAll(async () => {
  await first?.database.drop()
  await second?.database.drop()
})

interface Stored {
  readonly content: { readonly content: ReadonlyArray<Record<string, unknown>> }
  readonly properties: Record<string, unknown>
  readonly aliases: ReadonlyArray<string>
}

/** The stored doc `title` in the folder `folder` of `at`. */
const docIn = async (at: Workspace, folder: string, title: string) => {
  const [row] = await at.database.superuser<Array<Stored>>`
    select d.content, d.properties, d.aliases from entities e
    join docs d on d.id = e.id join entities p on p.id = e.parent_id
    where p.title = ${folder} and e.title = ${title} and e.deleted_at is null`
  if (row === undefined) throw new Error(`no doc ${folder}/${title}`)
  return row
}

const idOf = async (at: Workspace, folder: string, title: string) => {
  const [row] = await at.database.superuser<Array<{ id: string }>>`
    select e.id from entities e join entities p on p.id = e.parent_id
    where p.title = ${folder} and e.title = ${title} and e.deleted_at is null`
  return row!.id
}

/** Every node of `type` in a stored doc, depth first. */
const nodes = (node: unknown, type: string): Array<Record<string, unknown>> => {
  const here = node as { type?: string; content?: ReadonlyArray<unknown> }
  return [
    ...(here.type === type ? [here as Record<string, unknown>] : []),
    ...(here.content ?? []).flatMap((child) => nodes(child, type)),
  ]
}
const attrsOf = (node: unknown, type: string) =>
  nodes(node, type).map((found) => found.attrs as Record<string, unknown>)

/** What the export of the imported vault holds: Obsidian's syntax, links by path. */
const EXPORTED: Record<string, string> = {
  "Vault/Projects/Plan.md": `---
aliases:
  - Roadmap
tags:
  - planning/q1
due: 2027-01-31
owner: "[[Ana]]"
status: draft
meeting: "2027-01-31T10:30"
related:
  - one
  - two
priority: 2
reviewed: true
cssclasses:
  - wide
---
# Goals

Ship the first release. ^goal-1

> [!warning] Mind the gap
> Callout body with **bold**.

A claim that needs a source.[^1]

![|300](../attachments/diagram.png)

![[spec sheet.pdf]]

Tags in text: #planning/q1 and #area/eng/web

[^1]: The source.
`,
  "Vault/Projects/Index.md": "Projects index, see [[Projects/Plan#Goals|the goals]].\n",
  "Vault/Notes/Index.md":
    "Notes index, see [[Projects/Index|Index]] and [[Projects/Plan|Roadmap]].\n",
  "Vault/Notes/Ana.md": "Ana's page.\n",
  "Vault/Notes/Q&A — café (draft).md": `Embeds:

![[Projects/Plan#Goals]]

![[Projects/Plan#^goal-1]]

Block link: [[Projects/Plan#^goal-1|Plan]], same-name: [[Notes/Index|Index]].
`,
  "Vault/Daily/2027-01-04.md": `# 2027-01-04

- [ ] Call [[Notes/Ana|Ana]]
- [x] Read [[Notes/Q&A — café (draft)|Q&A — café (draft)]]
`,
  "Vault/Templates/Daily.md": "# {{date}}\n\n- [ ]\n",
}

let imported: { readonly rootFolderId: EntityId }

test("a vault written in Obsidian's style imports item by item", async () => {
  const done = await importZip(first, await zipOf(first.database, HAND))
  expect(done.status).toBe("done")
  imported = { rootFolderId: done.rootFolderId as EntityId }
  expect(done.report).toMatchObject({
    notes: 7,
    folders: 4,
    attachments: 2,
    unresolvedLinks: 0,
    // Obsidian's settings folder is not a note.
    issues: [{ code: "skipped_entry", subject: "Vault/.obsidian" }],
  })
  const plan = await docIn(first, "Projects", "Plan")
  const ana = await idOf(first, "Notes", "Ana")
  const planId = await idOf(first, "Projects", "Plan")
  // Properties of every Obsidian type; a date and time has no type of its own here: text.
  expect(plan.aliases).toEqual(["Roadmap"])
  expect(plan.properties).toEqual({
    tags: { type: "list", value: ["planning/q1"] },
    status: { type: "text", value: "draft" },
    priority: { type: "number", value: 2 },
    reviewed: { type: "checkbox", value: true },
    due: { type: "date", value: "2027-01-31" },
    owner: { type: "link", value: ana },
    related: { type: "list", value: ["one", "two"] },
    meeting: { type: "text", value: "2027-01-31T10:30" },
    cssclasses: { type: "list", value: ["wide"] },
  })
  const goals = attrsOf(plan.content, "heading")[0]!
  expect(attrsOf(plan.content, "paragraph")[0]!.id).toBe("goal-1")
  expect(attrsOf(plan.content, "callout")).toMatchObject([
    { type: "warning", title: "Mind the gap" },
  ])
  expect(nodes(plan.content, "footnoteRef")).toHaveLength(1)
  expect(nodes(plan.content, "footnote")).toHaveLength(1)
  expect(attrsOf(plan.content, "image")).toMatchObject([{ width: 300 }])
  expect(attrsOf(plan.content, "fileAttachment")).toMatchObject([{ name: "spec sheet.pdf" }])
  expect(attrsOf(plan.content, "tag").map((tag) => tag.path)).toEqual([
    "planning/q1",
    "area/eng/web",
  ])

  const embeds = attrsOf((await docIn(first, "Notes", "Q&A — café (draft)")).content, "embed")
  expect(embeds.map((embed) => [embed.targetId, embed.anchor])).toEqual([
    [planId, goals.id],
    [planId, "^goal-1"],
  ])
  const notesIndex = attrsOf((await docIn(first, "Notes", "Index")).content, "wikilink")
  // `[[Projects/Index]]` goes to the note of that path; `[[Roadmap]]` reads as written.
  expect(notesIndex.map((link) => [link.targetId, link.alias])).toEqual([
    [await idOf(first, "Projects", "Index"), null],
    [planId, "Roadmap"],
  ])
  const daily = await docIn(first, "Daily", "2027-01-04")
  expect(attrsOf(daily.content, "taskItem").map((item) => item.checked)).toEqual([false, true])
  expect(attrsOf(daily.content, "wikilink").map((link) => link.title)).toEqual([
    "Ana",
    "Q&A — café (draft)",
  ])
  // A template keeps its placeholders for whoever uses it.
  expect(JSON.stringify((await docIn(first, "Templates", "Daily")).content)).toContain("{{date}}")
}, 60_000)

test("its export reads as Obsidian's format and imports into an empty workspace unchanged", async () => {
  const exported = await unzip(first.database, await exportZip(first, imported.rootFolderId))
  expect(Object.keys(exported).toSorted()).toEqual(
    [
      ...Object.keys(EXPORTED),
      "Vault/Projects/",
      "Vault/Notes/",
      "Vault/Daily/",
      "Vault/Templates/",
      "Vault/attachments/diagram.png",
      "Vault/attachments/spec sheet.pdf",
    ].toSorted(),
  )
  for (const [path, text] of Object.entries(EXPORTED)) {
    expect([path, decoder.decode(exported[path]!)]).toEqual([path, text])
  }
  expect(exported["Vault/attachments/diagram.png"]).toEqual(PNG)

  const zip = await zipOf(second.database, exported)
  const again = await importZip(second, zip)
  expect(again.report).toMatchObject({ unresolvedLinks: 0, issues: [] })
  const back = await unzip(second.database, await exportZip(second, again.rootFolderId as EntityId))
  expect(Object.keys(back).toSorted()).toEqual(Object.keys(exported).toSorted())
  for (const [path, bytes] of Object.entries(exported)) {
    expect([path, decoder.decode(back[path]!)]).toEqual([path, decoder.decode(bytes)])
  }
  for (const [folder, title] of [
    ["Projects", "Plan"],
    ["Notes", "Q&A — café (draft)"],
    ["Daily", "2027-01-04"],
  ] as const) {
    const [before, after] = [await docIn(first, folder, title), await docIn(second, folder, title)]
    expect(after.aliases).toEqual(before.aliases)
    expect(Object.keys(after.properties).toSorted()).toEqual(
      Object.keys(before.properties).toSorted(),
    )
  }
}, 60_000)

test("a workspace made here exports names Obsidian accepts, links by path, daily notes by date", async () => {
  const as = runAs(first.database, first.owner.actor)
  await as(openDailyNote({ date: "2027-01-04" as never }))
  const notes = (await as(createFolder.execute({ parentId: space, title: "Made here" })))
    .id as EntityId
  const a = (await as(createFolder.execute({ parentId: notes, title: "A" }))).id as EntityId
  const b = (await as(createFolder.execute({ parentId: notes, title: "B" }))).id as EntityId
  const odd = (await as(createDoc.execute({ parentId: notes, title: "Q1: plan / review?" }))).id
  const inA = (await as(createDoc.execute({ parentId: a, title: "Minutes" }))).id
  const inB = (await as(createDoc.execute({ parentId: b, title: "Minutes" }))).id
  const links = (await as(createDoc.execute({ parentId: notes, title: "Links" }))).id
  const link = (targetId: string, title: string) => ({
    type: "wikilink",
    attrs: { targetType: "doc", targetId, title, anchor: null, alias: null },
  })
  await as(
    saveDocContent.execute({
      docId: links,
      ydocState: jsonToState({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [link(odd, "Q1: plan / review?"), link(inA, "Minutes"), link(inB, "Minutes")],
          },
        ],
      }),
    }),
  )
  const exported = await unzip(first.database, await exportZip(first, notes))
  // Characters Obsidian refuses in a name become `-`; same-name notes are told apart by path.
  expect(Object.keys(exported).toSorted()).toEqual([
    "Made here/A/",
    "Made here/A/Minutes.md",
    "Made here/B/",
    "Made here/B/Minutes.md",
    "Made here/Links.md",
    "Made here/Q1- plan - review-.md",
  ])
  expect(decoder.decode(exported["Made here/Links.md"]!)).toBe(
    "[[Q1- plan - review-|Q1: plan / review?]][[A/Minutes|Minutes]][[B/Minutes|Minutes]]\n",
  )
  const daily = await unzip(first.database, await exportZip(first, undefined))
  // The person's daily note, named by its date as Obsidian's daily notes are.
  expect(Object.keys(daily)).toContain("Workspace/Daily notes/2027-01-04.md")
  const again = await importZip(second, await zipOf(second.database, exported))
  expect(again.report).toMatchObject({ notes: 4, resolvedLinks: 3, unresolvedLinks: 0, issues: [] })
  const back = attrsOf((await docIn(second, "Made here", "Links")).content, "wikilink")
  expect(back.map((link) => link.alias)).toEqual(["Q1: plan / review?", "Minutes", "Minutes"])
  expect(new Set(back.map((link) => link.targetId)).size).toBe(3)
}, 60_000)
