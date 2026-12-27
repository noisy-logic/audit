import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { uploadFile } from "@audit/application/files/commands"
import { createTeam } from "@audit/application/identity/commands"
import {
  createBoard,
  createProject,
  grantProjectAccess,
} from "@audit/application/projects/commands"
import { quick, search } from "@audit/application/search/queries"
import type { EntityId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"

let database: TestDatabase
let owner: Person
let reader: Person
const ids: Record<string, string> = {}

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  reader = await addPerson(database, owner, "Quokkaperson Reader", "member")
  const as = runAs(database, owner.actor)
  const team = await as(createTeam.execute({ name: "Quokkateam", slug: "quokkateam" }))
  ids.team = team
  const project = await as(
    createProject.execute({ key: "QHIT", name: "Quokkahits", visibility: "workspace" }),
  )
  await as(createBoard.execute({ projectId: project.id, name: "Quokkaboard" }))
  await as(
    grantProjectAccess.execute({
      projectId: project.id,
      principalType: "user",
      principalId: reader.userId,
      role: "editor",
    }),
  )
  const file = await as(
    uploadFile.execute({
      parentId: project.id as EntityId,
      name: "quokkafile.pdf",
      content: new Blob([new TextEncoder().encode("%PDF-1.4\n%body\n")]),
    }),
  )
  ids.file = file.id
}, 120_000)

afterAll(() => database.drop())

const urlOf = async (q: string, types: string) => {
  const page = await runAs(database, owner.actor)(search({ q, types }))
  return page.hits.map((hit) => [hit.type, hit.url])
}

describe("where a search hit opens", () => {
  test("a person opens the conversation with them", async () => {
    expect(await urlOf("Quokkaperson", "user")).toEqual([["user", `/dm/${reader.userId}`]])
  })

  test("a team opens its page for an admin", async () => {
    expect(await urlOf("Quokkateam", "team")).toEqual([["team", `/admin/teams?team=${ids.team}`]])
  })

  test("a workspace team is left out for people who cannot open it", async () => {
    const page = await runAs(database, reader.actor)(search({ q: "Quokkateam", types: "team" }))
    expect(page.hits).toEqual([])
    const quickHits = await runAs(database, reader.actor)(quick({ q: "Quokkateam" }))
    expect(quickHits.filter((hit) => hit.type === "team")).toEqual([])
  })

  test("a file opens its preview", async () => {
    expect(await urlOf("quokkafile", "file")).toEqual([["file", `/files/${ids.file}`]])
  })

  test("your own person opens your profile, not a conversation with yourself", async () => {
    const page = await runAs(database, reader.actor)(search({ q: "Quokkaperson", types: "user" }))
    expect(page.hits.map((hit) => hit.url)).toEqual(["/settings/profile"])
    const quickHits = await runAs(database, reader.actor)(quick({ q: "Quokkaperson" }))
    expect(quickHits.filter((hit) => hit.type === "user").map((hit) => hit.url)).toEqual([
      "/settings/profile",
    ])
  })

  test("a board opens its project's board", async () => {
    expect(await urlOf("Quokkaboard", "board")).toEqual([["board", "/p/QHIT/board"]])
  })

  test("a project's team is found by its managers only", async () => {
    // The project's own team, named after it; the reader edits the project but does not manage it.
    expect(await urlOf("Quokkahits", "team")).toEqual([["team", "/p/QHIT/settings"]])
    const page = await runAs(database, reader.actor)(search({ q: "Quokkahits", types: "team" }))
    expect(page.hits).toEqual([])
  })
})
