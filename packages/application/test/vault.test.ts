import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  createDoc,
  setDocAliases,
  setDocProperties,
  setDocRestricted,
} from "@audit/application/docs/commands"
import { saveDocContent } from "@audit/application/docs/content"
import { createFolder, setFolderRestricted } from "@audit/application/docs/folders"
import { uploadFile } from "@audit/application/files/commands"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { createTask } from "@audit/application/tasks/commands"
import { exportVault, prepareVaultExport, vaultZip } from "@audit/application/vault/export"
import { getVaultImport, runVaultImport, startVaultImport } from "@audit/application/vault/import"
import { ZipArchive } from "@audit/application/shared/zip"
import type { MarkdownMode } from "@audit/domain/docs/schema"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { VaultImport, VaultImportFailure } from "@audit/domain/docs/vault"
import type { BoardId, DocId, EntityId, FolderId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { jsonToState } from "@audit/editor/ydoc"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import {
  addPerson,
  exitAs,
  type Person,
  runAs,
  setupWorkspace,
  system,
} from "@audit/testkit/fixtures"
import { Effect, Exit, Stream } from "effect"
import {
  SAMPLE_ATTACHMENTS,
  SAMPLE_NOTES,
  SAMPLE_VAULT_NAME,
  sampleVault,
} from "./fixtures/sample-vault.ts"

let database: TestDatabase
let owner: Person
let member: Person

const space = WORKSPACE_SPACE_ID as EntityId
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const concat = (chunks: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

/** A zip of `files` (path → text or bytes), written by the app's own codec. */
const zipOf = (files: Readonly<Record<string, string | Uint8Array>>) =>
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

/** The files of a zip, path → text. */
const unzip = (bytes: Uint8Array) =>
  database.runtime.runPromise(
    Effect.gen(function* () {
      const archive = yield* ZipArchive
      const blob = new Blob([bytes])
      const out: Record<string, Uint8Array> = {}
      for (const entry of yield* archive.list(blob, { maxEntries: 100_000 })) {
        out[entry.name] = yield* archive.read(blob, entry)
      }
      return out
    }),
  )

const importZip = async (
  person: Person,
  parentId: EntityId,
  bytes: Uint8Array,
  name = "vault.zip",
): Promise<VaultImport> => {
  const started = await runAs(
    database,
    person.actor,
  )(startVaultImport.execute({ parentId, name, content: new Blob([bytes]) }))
  expect(started.status).toBe("queued")
  await runAs(database, system)(runVaultImport(started.id))
  return runAs(database, person.actor)(getVaultImport(started.id))
}

const exportZip = (person: Person, rootId: EntityId | undefined, mode: MarkdownMode) =>
  runAs(
    database,
    person.actor,
  )(
    Effect.gen(function* () {
      const vault = yield* prepareVaultExport(rootId, mode)
      yield* exportVault.execute({
        rootId: rootId ?? null,
        mode,
        docs: vault.docs,
        files: vault.files,
      })
      const chunks = yield* Stream.runCollect(yield* vaultZip(vault))
      return concat([...chunks])
    }),
  )

const newDoc = (parentId: EntityId, title: string) =>
  runAs(database, owner.actor)(createDoc.execute({ parentId, title })).then((doc) => doc.id)

const newFolder = (parentId: EntityId, title: string) =>
  runAs(
    database,
    owner.actor,
  )(createFolder.execute({ parentId, title })).then((folder) => folder.id as FolderId)

/** Every folder and doc under `rootId`, as `folder path/` and `folder path/title`, sorted. */
const treeUnder = async (rootId: string) =>
  (
    await database.superuser<Array<{ path: string }>>`
      with recursive tree(id, type, path) as (
        select e.id, e.type, e.title from entities e
        where e.parent_id = ${rootId} and e.deleted_at is null and e.type in ('doc', 'folder')
        union all
        select e.id, e.type, t.path || '/' || e.title from entities e join tree t on e.parent_id = t.id
        where e.deleted_at is null and e.type in ('doc', 'folder'))
      select case when type = 'folder' then path || '/' else path end as path from tree`
  )
    .map((row) => row.path)
    .toSorted()

const save = (docId: DocId, content: ReadonlyArray<JsonNode>) =>
  runAs(
    database,
    owner.actor,
  )(saveDocContent.execute({ docId, ydocState: jsonToState({ type: "doc", content }) }))

const text = (value: string): JsonNode => ({ type: "text", text: value })
const paragraph = (id: string, ...content: JsonNode[]): JsonNode => ({
  type: "paragraph",
  attrs: { id },
  content,
})
const heading = (id: string, value: string): JsonNode => ({
  type: "heading",
  attrs: { level: 2, id },
  content: [text(value)],
})
const link = (targetId: string, title: string, anchor: string | null = null): JsonNode => ({
  type: "wikilink",
  attrs: { targetType: "doc", targetId, title, anchor, alias: null },
})

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  member = await addPerson(database, owner, "Mia", "member")
}, 60_000)

afterAll(() => database.drop())

describe("vault import", () => {
  test("a 1,000-note sample vault imports with every link resolved", async () => {
    const zip = await zipOf(sampleVault())
    const done = await importZip(owner, space, zip, "sample.zip")
    expect(done.failure).toBeNull()
    expect(done.status).toBe("done")
    expect(done.report?.issues).toEqual([])
    expect(done.report).toMatchObject({
      notes: SAMPLE_NOTES,
      attachments: SAMPLE_ATTACHMENTS,
      unresolvedLinks: 0,
      moreIssues: 0,
    })
    const rootId = done.rootFolderId!

    // Every wikilink and embed stored for the imported docs has a target.
    const [links] = await database.superuser`
        with recursive tree(id) as (
          select ${rootId}::uuid union all
          select e.id from entities e join tree t on e.parent_id = t.id
          where e.type in ('doc', 'folder'))
        select count(*)::int as total,
          count(*) filter (where r.target_id is null)::int as unresolved
        from "references" r join tree t on r.source_id = t.id
        where r.kind in ('wikilink', 'embed')`
    expect(links.unresolved).toBe(0)
    expect(links.total).toBeGreaterThan(SAMPLE_NOTES * 4)

    // A heading link points at the heading's id, a block link at the block.
    const [note] = await database.superuser`
        select d.id, d.content, d.aliases, d.properties from docs d join entities e on e.id = d.id
        where e.title = 'Note 5' and e.deleted_at is null`
    const content = JSON.stringify(note.content)
    const [target] = await database.superuser`
        select a.anchor_id from doc_anchors a join entities e on e.id = a.doc_id
        where e.title = 'Note 38' and a.kind = 'heading' and a.text = 'Details'`
    expect(content).toContain(`"anchor":"${target.anchor_id}"`)
    expect(content).toContain(`"anchor":"^b70"`)
    expect(content).toMatch(/"type":"image","attrs":\{[^}]*"src":"\/files\//)
    expect(note.aliases).toEqual(["Alias 5"])
    expect(note.properties).toEqual({
      tags: { type: "list", value: ["gen/area-5"] },
      priority: { type: "number", value: 0 },
      reviewed: { type: "checkbox", value: false },
    })
    const tags = await database.superuser`
        select t.path from entity_tags et join tags t on t.id = et.tag_id where et.entity_id = ${note.id}
        order by t.path`
    expect(tags.map((row: { path: string }) => row.path)).toEqual(["gen/area-5", "topic/t0"])

    // One trail row names the root with the counts; no row per doc.
    const rows = await database.superuser`
        select action, entity_id, meta from trail_events
        where action in ('doc.vault_import', 'doc.create', 'doc.import')`
    expect(rows).toHaveLength(1)
    expect(rows[0].entity_id).toBe(rootId)
    expect(rows[0].meta.details).toMatchObject({ notes: SAMPLE_NOTES, unresolvedLinks: 0 })
    const [root] = await database.superuser`select title from entities where id = ${rootId}`
    expect(root.title).toBe(SAMPLE_VAULT_NAME)
  }, 180_000)

  test("unresolved and ambiguous links stay unresolved and are reported", async () => {
    const existing = await newDoc(space, "Existing elsewhere")
    const zip = await zipOf({
      "Linked.md": "[[Nowhere]] [[Twin]] [[Existing elsewhere]] [[Linked#No such heading]]\n",
      "a/Twin.md": "one\n",
      "b/Twin.md": "two\n",
      ".obsidian/app.json": "{}",
      ".obsidian/workspace.json": "{}",
    })
    const done = await importZip(owner, space, zip, "links.zip")
    expect(done.status).toBe("done")
    const issues = done.report!.issues.map((issue) => [issue.code, issue.path, issue.subject])
    expect(issues).toEqual(
      expect.arrayContaining([
        ["skipped_entry", ".obsidian", ".obsidian"],
        ["unresolved_link", "Linked.md", "Nowhere"],
        ["ambiguous_link", "Linked.md", "Twin"],
        ["missing_anchor", "Linked.md", "Linked#No such heading"],
      ]),
    )
    expect(done.report!.unresolvedLinks).toBe(2)
    const [linked] = await database.superuser`
      select d.content from docs d join entities e on e.id = d.id
      where e.title = 'Linked' and e.parent_id = ${done.rootFolderId}`
    expect(JSON.stringify(linked.content)).toContain(existing)
  })

  test("malicious and oversized zips are refused and leave nothing behind", async () => {
    const count = async () =>
      (
        await database.superuser`
          select count(*)::int as n from entities where type in ('doc', 'folder')`
      )[0].n
    const before = await count()
    const cases: Array<[Record<string, string>, VaultImportFailure]> = [
      [{ "../escape.md": "x" }, "unsafe_path"],
      [{ "/etc/passwd.md": "x" }, "unsafe_path"],
      [{ "C:/Windows/evil.md": "x" }, "unsafe_path"],
      [{ "a\\..\\..\\evil.md": "x" }, "unsafe_path"],
      [{ [`${"d/".repeat(40)}deep.md`]: "x" }, "too_deep"],
      [
        Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`n${i}.md`, "x"])),
        "too_many_notes",
      ],
    ]
    for (const [files, failure] of cases) {
      const done = await importZip(owner, space, await zipOf(files))
      expect([done.status, done.failure]).toEqual(["failed", failure])
    }
    const garbage = await importZip(owner, space, encoder.encode("not a zip at all"))
    expect(garbage.failure).toBe("not_a_zip")

    // A zip bomb: an entry that inflates far past the size its headers declare.
    const bomb = await zipOf({ "bomb.md": "a".repeat(4 * 1024 * 1024) })
    const view = new DataView(bomb.buffer)
    view.setUint32(22, 100, true)
    for (let at = bomb.length - 22; at >= 0; at--) {
      if (view.getUint32(at, true) === 0x02014b50) {
        view.setUint32(at + 24, 100, true)
        break
      }
    }
    expect((await importZip(owner, space, bomb)).failure).toBe("not_a_zip")
    expect(await count()).toBe(before)
    const [blobs] = await database.superuser`
      select count(*)::int as n from vault_imports where zip_key is not null`
    expect(blobs.n).toBe(0)
  })

  test("only the importer reads an import; a viewer of the folder cannot import into it", async () => {
    const done = await importZip(owner, space, await zipOf({ "A.md": "a" }))
    const exit = await exitAs(database, member.actor)(getVaultImport(done.id))
    expect(Exit.isFailure(exit)).toBe(true)
    const project = await runAs(
      database,
      owner.actor,
    )(createProject.execute({ name: "Vaults", visibility: "restricted" }))
    const refused = await exitAs(
      database,
      member.actor,
    )(
      startVaultImport.execute({
        parentId: project.id as EntityId,
        name: "x.zip",
        content: new Blob([await zipOf({ "A.md": "a" })]),
      }),
    )
    expect(Exit.isFailure(refused)).toBe(true)
  })

  test("ids the vault carries are kept only when the importer can see them", async () => {
    const hidden = await newDoc(space, "Board pack")
    await runAs(
      database,
      owner.actor,
    )(setDocRestricted.execute({ docId: hidden, restricted: true }))
    const zip = await zipOf({
      "Note.md": [
        "---",
        `related: "[[Board pack]]<!--audit:link:${hidden}-->"`,
        "---",
        `See [[Board pack]]<!--audit:doc:${hidden}-->`,
        "",
        `![[Board pack]]<!--audit:doc:${hidden}-->`,
        "",
      ].join("\n"),
    })
    const done = await importZip(member, space, zip)
    expect(done.status).toBe("done")
    const rows = await database.superuser`
      select d.content, d.properties from docs d join entities e on e.id = d.id
      where e.parent_id = ${done.rootFolderId}`
    expect(JSON.stringify(rows)).not.toContain(hidden)
    const [refs] = await database.superuser`
      select count(*)::int as n from "references" where target_id = ${hidden}`
    expect(refs.n).toBe(0)
    // Reported like any link to nothing: the importer learns nothing about the hidden doc.
    const codes = done.report!.issues.map((issue) => issue.code).sort()
    expect(codes).toEqual(["unresolved_link", "unresolved_link", "unresolved_property_link"])
  })
})

describe("vault export", () => {
  test("includes only what the requester can read, and no hidden title", async () => {
    const folder = await newFolder(space, "Handbook")
    const open = await newDoc(folder, "Onboarding")
    const secret = await newFolder(folder, "Secret plan")
    await newDoc(secret, "Inside the plan")
    await save(open, [paragraph("p1", text("Welcome"))])
    await runAs(
      database,
      owner.actor,
    )(setFolderRestricted.execute({ folderId: secret, restricted: true }))

    const asMember = await unzip(await exportZip(member, folder, "portable"))
    const names = Object.keys(asMember)
    expect(names).toContain("Handbook/Onboarding.md")
    const all =
      names.join("\n") +
      Object.values(asMember)
        .map((bytes) => decoder.decode(bytes))
        .join("\n")
    expect(all).not.toContain("Secret plan")
    for (const name of names) expect(name).not.toContain("Secret")

    const asOwner = Object.keys(await unzip(await exportZip(owner, folder, "portable")))
    expect(asOwner).toContain("Handbook/Secret plan/")
    expect(asOwner).toContain("Handbook/Secret plan/Inside the plan.md")

    // A hidden root answers like a missing one.
    const exit = await exitAs(database, member.actor)(prepareVaultExport(secret, "portable"))
    expect(Exit.isFailure(exit)).toBe(true)
    const [row] = await database.superuser`
      select count(*)::int as n from trail_events where action = 'vault.exported' and entity_id = ${folder}`
    expect(row.n).toBe(2)
  })

  test("a lossless export imports back to the same tree and docs", async () => {
    const project = await runAs(
      database,
      owner.actor,
    )(createProject.execute({ name: "Round trip" }))
    const root = await newFolder(space, "Guide")
    // `Guide/Guide.md` is an ordinary note of the folder, as in Obsidian.
    const guide = await newDoc(root, "Guide")
    const setup = await newFolder(root, "Setup")
    const child = await newDoc(setup, "Setup / install")
    const grandchild = await newDoc(setup, "Details")
    const sibling = await newDoc(root, "FAQ")
    await newFolder(root, "Empty for now")
    const image = await runAs(
      database,
      owner.actor,
    )(
      uploadFile.execute({
        parentId: guide as EntityId,
        name: "diagram one.png",
        content: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])]),
      }),
    )
    const pdf = await runAs(
      database,
      owner.actor,
    )(
      uploadFile.execute({
        parentId: sibling as EntityId,
        name: "manual.pdf",
        content: new Blob([encoder.encode("%PDF-1.4\n")]),
      }),
    )
    await save(guide, [
      heading("h1root", "Overview"),
      paragraph("p1root", text("See "), link(child, "Setup / install", "h1setup"), text(".")),
      { type: "image", attrs: { id: null, src: `/files/${image.id}`, alt: "Diagram", width: 300 } },
    ])
    await save(child, [
      heading("h1setup", "Install"),
      paragraph("blk001", text("Block "), { type: "tag", attrs: { path: "setup/step" } }),
      {
        type: "embed",
        attrs: {
          id: "emb001",
          targetType: "doc",
          targetId: grandchild,
          anchor: null,
          title: "Details",
        },
      },
    ])
    await save(grandchild, [
      paragraph("p1det", link(child, "Setup / install", "^blk001"), link(guide, "Guide")),
    ])
    await save(sibling, [
      { type: "fileAttachment", attrs: { id: null, fileId: pdf.id, name: "manual.pdf", size: 9 } },
      paragraph("p1faq", link(guide, "", "h1root")),
    ])
    const asOwner = runAs(database, owner.actor)
    await asOwner(setDocAliases.execute({ docId: child, aliases: ["Install guide"] }))
    await asOwner(
      setDocProperties.execute({
        docId: sibling,
        properties: {
          tags: { type: "list", value: ["faq"] },
          owner: { type: "link", value: guide as EntityId },
          due: { type: "date", value: "2027-01-31" },
        },
      }),
    )

    const first = await exportZip(owner, root, "lossless")
    const done = await importZip(owner, project.id as EntityId, first, "guide.zip")
    expect(done.report?.issues).toEqual([])
    expect(done.report?.unresolvedLinks).toBe(0)
    expect(await treeUnder(done.rootFolderId!)).toEqual(await treeUnder(root))
    expect(await treeUnder(root)).toEqual([
      "Empty for now/",
      "FAQ",
      "Guide",
      "Setup/",
      "Setup/Details",
      "Setup/Setup / install",
    ])
    const second = await exportZip(owner, done.rootFolderId as EntityId, "lossless")

    // Same files, same text, ids aside: map every old id to the new one by title or file name.
    const before = await unzip(first)
    const after = await unzip(second)
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort())
    const ids = new Map<string, string>()
    const titled = async (id: string) =>
      (await database.superuser`select title from entities where id = ${id}`)[0].title as string
    for (const old of [guide, child, grandchild, sibling, image.id, pdf.id]) {
      const title = await titled(old)
      const [fresh] = await database.superuser`
        with recursive tree(id) as (
          select ${done.rootFolderId}::uuid union all
          select e.id from entities e join tree t on e.parent_id = t.id)
        select e.id from entities e join tree t on t.id = e.id
        where e.title = ${title} and e.type <> 'folder'`
      ids.set(old, fresh.id)
    }
    for (const [path, bytes] of Object.entries(before)) {
      let expected = decoder.decode(bytes)
      for (const [old, fresh] of ids) expected = expected.replaceAll(old, fresh)
      expect(decoder.decode(after[path]!)).toBe(expected)
    }
    expect(decoder.decode(before["Guide/Guide.md"]!)).toContain("](attachments/diagram%20one.png")
    expect(decoder.decode(before["Guide/Setup/Setup - install.md"]!)).toContain(
      "audit.title: Setup / install",
    )
    expect(before["Guide/Empty for now/"]).toEqual(new Uint8Array(0))
  })

  test("the generated vault exports and imports back to the same tree", async () => {
    const done = await importZip(owner, space, await zipOf(sampleVault()), "again.zip")
    const tree = await treeUnder(done.rootFolderId!)
    const back = await importZip(
      owner,
      space,
      await exportZip(owner, done.rootFolderId as EntityId, "lossless"),
      "back.zip",
    )
    expect(back.report?.issues).toEqual([])
    expect(await treeUnder(back.rootFolderId!)).toEqual(tree)
  }, 300_000)
})

describe("vault folders", () => {
  test("folders stay folders, empty ones too; a note named like its folder is a note in it", async () => {
    const zip = await zipOf({
      "Projects/": new Uint8Array(0),
      "Projects/Projects.md": "the folder's own note\n",
      "Projects/Alpha/Alpha.md": "alpha\n",
      "Projects.md": "beside the folder\n",
      "Empty/": new Uint8Array(0),
      "Empty/Nested/": new Uint8Array(0),
      "assets/logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
      "Home.md": "![[logo.png]] [[Projects/Alpha/Alpha]] [[Projects/Projects]]\n",
    })
    const done = await importZip(owner, space, zip, "folders.zip")
    expect(done.report?.issues).toEqual([])
    expect(done.report).toMatchObject({ notes: 4, folders: 4, attachments: 1, unresolvedLinks: 0 })
    expect(await treeUnder(done.rootFolderId!)).toEqual([
      "Empty/",
      "Empty/Nested/",
      "Home",
      "Projects",
      "Projects/",
      "Projects/Alpha/",
      "Projects/Alpha/Alpha",
      "Projects/Projects",
    ])
    const [home] = await database.superuser`
      select d.content from docs d join entities e on e.id = d.id
      where e.title = 'Home' and e.parent_id = ${done.rootFolderId}`
    const [alpha] = await database.superuser`
      select e.id from entities e join entities f on f.id = e.parent_id
      where e.title = 'Alpha' and e.type = 'doc' and f.title = 'Alpha'
        and f.parent_id in (select id from entities where parent_id = ${done.rootFolderId})`
    expect(JSON.stringify(home.content)).toContain(alpha.id)
  })
})

describe("vault and project names", () => {
  const taskLink = (targetId: string): JsonNode => ({
    type: "wikilink",
    attrs: { targetType: "task", targetId, title: "Fix the login", anchor: null, alias: null },
  })

  test("a project's folder is its slug; tasks are bare refs, docs their real paths", async () => {
    const project = await runAs(
      database,
      owner.actor,
    )(createProject.execute({ name: "Docs Site", visibility: "workspace" }))
    const projectId = project.id as EntityId
    const boardId = (await runAs(database, owner.actor)(defaultBoardId(project.id))) as BoardId
    const task = await runAs(
      database,
      owner.actor,
    )(createTask.execute({ boardId, title: "Fix the login" }))
    const guides = await newFolder(projectId, "Guides")
    const onboarding = await newDoc(guides, "Onboarding")
    const index = await newDoc(projectId, "Index")
    await save(index, [
      paragraph(
        "p1idx",
        text("Read "),
        link(onboarding, "Onboarding"),
        text(", then "),
        taskLink(task.id),
      ),
      paragraph("p2idx", {
        type: "mention",
        attrs: { id: task.id, type: "task", label: "Fix the login" },
      }),
    ])
    const hub = await newDoc(space, "Project hub")
    await save(hub, [paragraph("p1hub", link(onboarding, "Onboarding"))])

    const files = await unzip(await exportZip(owner, undefined, "portable"))
    expect(decoder.decode(files["Workspace/docs-site/Index.md"]!)).toBe(
      "Read [[docs-site/Guides/Onboarding|Onboarding]], then docs-site#1\n\ndocs-site#1\n",
    )
    expect(files["Workspace/docs-site/Guides/Onboarding.md"]).toBeDefined()
    expect(decoder.decode(files["Workspace/Project hub.md"]!)).toBe(
      "[[docs-site/Guides/Onboarding|Onboarding]]\n",
    )

    // A project's own vault: the slug is its top folder; export, import, export gives the same.
    const first = await unzip(await exportZip(owner, projectId, "portable"))
    expect(decoder.decode(first["docs-site/Index.md"]!)).toContain(
      "[[Guides/Onboarding|Onboarding]], then docs-site#1",
    )
    const copy = await runAs(
      database,
      owner.actor,
    )(createProject.execute({ name: "Copy", visibility: "workspace" }))
    const done = await importZip(
      owner,
      copy.id as EntityId,
      await exportZip(owner, projectId, "portable"),
      "docs-site.zip",
    )
    expect(done.report?.issues).toEqual([])
    const second = await unzip(await exportZip(owner, done.rootFolderId as EntityId, "portable"))
    const relative = (all: Record<string, Uint8Array>) =>
      Object.fromEntries(
        Object.entries(all).map(([path, bytes]) => [
          path.slice(path.indexOf("/") + 1),
          decoder.decode(bytes),
        ]),
      )
    expect(relative(second)).toEqual(relative(first))
  }, 180_000)

  test("Obsidian's [[project/path]] links and refs import working; v2.1.0's task links are text", async () => {
    const project = await runAs(
      database,
      owner.actor,
    )(createProject.execute({ name: "Field Ops", visibility: "workspace" }))
    const boardId = (await runAs(database, owner.actor)(defaultBoardId(project.id))) as BoardId
    const task = await runAs(database, owner.actor)(createTask.execute({ boardId, title: "Go" }))
    const runbook = await newDoc(project.id as EntityId, "Runbook")
    const zip = await zipOf({
      "Notes.md": [
        "See [[field-ops/Runbook]] and field-ops#1, [[field-ops#1|the task]].",
        "",
        "Old [[OPS-1]] and [[Go]]<!--audit:task:6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b--> links.",
        "",
      ].join("\n"),
    })
    const done = await importZip(owner, space, zip, "obsidian.zip")
    expect(done.report?.issues).toEqual([
      { code: "unresolved_link", path: "Notes.md", subject: "OPS-1" },
    ])
    const [notes] = await database.superuser`
      select d.content from docs d join entities e on e.id = d.id
      where e.title = 'Notes' and e.parent_id = ${done.rootFolderId}`
    const stored = JSON.stringify(notes.content)
    expect(stored).toContain(runbook)
    expect(stored.split(task.id).length).toBe(3)
    expect(stored).toContain(" and Go links.")
  })

  test("a folder's link is its path with a /, a file's its name; both come back unchanged", async () => {
    const project = await runAs(
      database,
      owner.actor,
    )(createProject.execute({ name: "Atlas", visibility: "workspace" }))
    const projectId = project.id as EntityId
    const guides = await newFolder(projectId, "Guides")
    const plan = await newDoc(guides, "Plan")
    const budget = await runAs(
      database,
      owner.actor,
    )(
      uploadFile.execute({
        parentId: plan as EntityId,
        name: "budget.xlsx",
        content: new Blob([new Uint8Array([1, 2, 3])]),
      }),
    )
    const index = await newDoc(projectId, "Index")
    const target = (targetType: string, targetId: string, title: string): JsonNode => ({
      type: "wikilink",
      attrs: { targetType, targetId, title, anchor: null, alias: null },
    })
    await save(index, [
      paragraph(
        "p1atl",
        text("See "),
        target("folder", guides, "Guides"),
        text(" and "),
        target("file", budget.id, "budget.xlsx"),
      ),
    ])
    const relative = (all: Record<string, Uint8Array>) =>
      Object.fromEntries(
        Object.entries(all).map(([path, bytes]) => [
          path.slice(path.indexOf("/") + 1),
          decoder.decode(bytes),
        ]),
      )
    for (const mode of ["portable", "lossless"] as const) {
      const zip = await exportZip(owner, projectId, mode)
      const first = relative(await unzip(zip))
      expect(first["Index.md"]).toMatch(
        mode === "portable"
          ? /^See \[\[Guides\/\]\] and \[\[budget\.xlsx\]\]\n/
          : /See \[\[Guides\/\]\]<!--audit:folder:[0-9a-f-]+--> and \[\[budget\.xlsx\]\]<!--audit:file:[0-9a-f-]+-->/,
      )
      const copy = await runAs(
        database,
        owner.actor,
      )(createProject.execute({ name: `Atlas copy ${mode}`, visibility: "workspace" }))
      const done = await importZip(owner, copy.id as EntityId, zip, "atlas.zip")
      expect(done.report?.issues).toEqual([])
      const [stored] = await database.superuser`
        select d.content from docs d join entities e on e.id = d.id
        where e.title = 'Index' and e.parent_id = ${done.rootFolderId}`
      const links = JSON.stringify(stored.content)
      expect(links).not.toContain(guides)
      expect(links).toContain('"targetType":"folder"')
      const second = relative(
        await unzip(await exportZip(owner, done.rootFolderId as EntityId, mode)),
      )
      const withoutIds = (all: Record<string, string>) =>
        Object.fromEntries(
          Object.entries(all).map(([path, body]) => [
            path,
            body.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "id"),
          ]),
        )
      expect(withoutIds(second)).toEqual(withoutIds(first))
    }
  }, 180_000)
})
