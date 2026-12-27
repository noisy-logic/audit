import { describe, expect, test } from "bun:test"
import type { EntityId, ProjectId } from "@audit/domain/ids"
import type { ProjectAddress } from "@audit/domain/projects/schema"
import type { SearchHit } from "@audit/domain/search/schema"
import { parseWikilinkQuery } from "../docs/wikilink-query.ts"
import {
  hashTaskFilter,
  mentionRows,
  mentionTabStep,
  pickerKey,
  projectCompletion,
  projectLink,
  projectRows,
  refLabel,
  scopedFilter,
  scopeRow,
  tagRows,
  wikilinkRows,
} from "./picker-rows.ts"

const hit = (id: string, type: string, title: string, url = "/"): SearchHit =>
  ({ entityId: id as EntityId, type, title, url, snippet: "" }) as unknown as SearchHit

describe("picker keys", () => {
  test("arrows wrap round the rows, Enter and Tab choose, and an empty list leaves keys alone", () => {
    expect(pickerKey("ArrowDown", 2, 3)).toEqual({ move: 0 })
    expect(pickerKey("ArrowUp", 0, 3)).toEqual({ move: 2 })
    expect(pickerKey("Tab", 1, 3)).toEqual({ choose: 1 })
    expect(pickerKey("Enter", 0, 0)).toBeNull()
    expect(pickerKey("a", 0, 3)).toBeNull()
  })

  test("Alt with an arrow steps through the mention tabs and wraps", () => {
    expect(mentionTabStep({ altKey: true, key: "ArrowLeft" }, "all")).toBe("events")
    expect(mentionTabStep({ altKey: false, key: "ArrowLeft" }, "all")).toBeNull()
  })
})

describe("[[ rows", () => {
  const base = {
    docId: "d0",
    docTitle: "Here",
    files: false,
    aliased: [],
    anchorTarget: undefined,
    anchors: [],
  }

  test("a title nobody has offers Create doc; an existing one does not; files only in embeds", () => {
    const rows = wikilinkRows({
      ...base,
      parsed: parseWikilinkQuery("Plan"),
      hits: [hit("d1", "doc", "Planning"), hit("f1", "file", "plan.pdf")],
    })
    expect(rows.map((row) => (row.kind === "target" ? row.label : row.kind))).toEqual([
      "Planning",
      "create",
    ])
    const exact = wikilinkRows({
      ...base,
      files: true,
      parsed: parseWikilinkQuery("plan"),
      hits: [hit("d1", "doc", "Plan"), hit("f1", "file", "plan.pdf")],
    })
    expect(exact.map((row) => row.kind)).toEqual(["target", "target"])
  })

  test("headings of the current doc come from its own anchors", () => {
    const rows = wikilinkRows({
      ...base,
      parsed: parseWikilinkQuery("#int"),
      hits: [],
      anchors: [
        { kind: "heading", anchorId: "intro", text: "Intro" },
        { kind: "block", anchorId: "b1", text: "Intro paragraph" },
      ] as never,
    })
    expect(rows).toEqual([
      {
        kind: "target",
        type: "heading",
        label: "Intro",
        item: { targetType: "doc", targetId: "d0", title: "Here", anchor: "intro", alias: null },
      },
    ])
  })
})

test("a new tag is offered after the ones in use", () => {
  expect(tagRows("plan", ["planning"])).toEqual([
    { path: "planning", isNew: false },
    { path: "plan", isNew: true },
  ])
  expect(tagRows("plan", ["plan"])).toEqual([{ path: "plan", isNew: false }])
})

describe("naming a project first", () => {
  const engineering = {
    projectId: "p1" as ProjectId,
    slug: "engineering",
    name: "Engineering",
  }
  const base = {
    docId: "d0",
    docTitle: "Here",
    files: false,
    aliased: [],
    anchorTarget: undefined,
    anchors: [],
  }

  test("engineering/ and engineering# limit the query to the project; [[Doc#Goals stays a heading", () => {
    expect(parseWikilinkQuery("engineering/onb|see")).toMatchObject({
      kind: "project",
      scope: { slug: "engineering", kind: "item", rest: "onb" },
      alias: "see",
      otherwise: { kind: "search", text: "engineering/onb" },
    })
    expect(parseWikilinkQuery("Engineering#3")).toMatchObject({
      kind: "project",
      scope: { slug: "engineering", kind: "task", rest: "3" },
      otherwise: { kind: "anchor", doc: "Engineering", text: "3" },
    })
    expect(parseWikilinkQuery("Plan#Goals").kind).toBe("anchor")
    expect(
      scopedFilter({ slug: "engineering", kind: "task", rest: "3" }, engineering.projectId),
    ).toEqual({ q: "3", projectId: engineering.projectId, types: "task", limit: 10 })
    expect(
      scopedFilter(
        { slug: "engineering", kind: "item", rest: "onb " },
        engineering.projectId,
        "doc",
      ),
    ).toEqual({ q: "onb", projectId: engineering.projectId, types: "doc", limit: 10 })
  })

  test("a found project's row comes first, then only its hits; not found, the query reads as plain", () => {
    const parsed = parseWikilinkQuery("engineering/onb")
    const scoped = wikilinkRows({
      ...base,
      parsed,
      scope: engineering,
      hits: [hit("d1", "doc", "Onboarding")],
    })
    expect(scoped.map((row) => (row.kind === "target" ? row.label : row.kind))).toEqual([
      "project",
      "Onboarding",
    ])
    const plain = wikilinkRows({ ...base, parsed, scope: null, hits: [] })
    expect(plain).toEqual([{ kind: "create", title: "engineering/onb" }])
  })

  test("the scope is the project the server found for the typed slug, named as the person knows it", () => {
    const projects = [{ id: engineering.projectId, name: "Engineering" }]
    const address = { projectId: engineering.projectId, slug: "engineering" } as ProjectAddress
    expect(scopeRow(address, projects)).toEqual(engineering)
    // Typed by an old slug, the project goes by its current one.
    expect(scopeRow(address, [])).toEqual({ ...engineering, name: "engineering" })
    expect(scopeRow(null, projects)).toBeNull()
    const rows = wikilinkRows({
      ...base,
      parsed: parseWikilinkQuery("eng/Gu"),
      scope: scopeRow(address, projects),
      hits: [hit("f1", "folder", "Guides")],
    })
    expect(rows[0]).toEqual({ kind: "project", project: engineering })
  })

  test("a project whose name the query starts is offered; Tab or / completes it", () => {
    const projects = [
      { id: "p1" as ProjectId, slug: "engineering", name: "Engineering" },
      { id: "p2" as ProjectId, slug: "sao-paulo", name: "São Paulo" },
      { id: "p3" as ProjectId, slug: null, name: null },
    ]
    expect(projectRows("Eng", projects)).toEqual([engineering])
    expect(projectRows("São", projects).map((row) => row.slug)).toEqual(["sao-paulo"])
    expect(projectRows("engineering/", projects)).toEqual([])
    expect(projectCompletion("Tab", engineering)).toBe("engineering/")
    expect(projectCompletion("/", engineering)).toBe("engineering/")
    expect(projectCompletion("a", engineering)).toBeNull()
    expect(projectCompletion("Enter", engineering)).toBeNull()
  })

  test("after engineering/ folders and files are offered; Enter on the project's row links it", () => {
    const scoped = wikilinkRows({
      ...base,
      parsed: parseWikilinkQuery("engineering/"),
      scope: engineering,
      hits: [hit("f1", "folder", "Guides"), hit("f2", "file", "budget.xlsx")],
    })
    expect(scoped.map((row) => (row.kind === "target" ? [row.type, row.label] : row.kind))).toEqual(
      ["project", ["folder", "Guides"], ["file", "budget.xlsx"]],
    )
    expect(projectLink(engineering, null)).toEqual({
      targetType: "project",
      targetId: engineering.projectId,
      title: "engineering",
      anchor: null,
      alias: null,
    })
    const plain = wikilinkRows({
      ...base,
      parsed: parseWikilinkQuery("Gui"),
      hits: [hit("f1", "folder", "Guides"), hit("f2", "file", "budget.xlsx")],
    })
    expect(plain.flatMap((row) => (row.kind === "target" ? [row.type] : []))).toEqual(["folder"])
  })

  test("# and digits inside a project ask for its tasks; tags and other places do not", () => {
    expect(hashTaskFilter("#12", engineering.projectId)).toEqual({
      q: "12",
      projectId: engineering.projectId,
      types: "task",
      limit: 10,
    })
    expect(hashTaskFilter("#12", null)).toBeNull()
    expect(hashTaskFilter("#plan", engineering.projectId)).toBeNull()
  })

  test("names show short inside their project and long elsewhere; hidden ones have none", () => {
    const task = {
      id: "t1" as EntityId,
      type: "task",
      title: "Fix",
      projectSlug: "engineering",
      number: 34,
      restricted: false,
      deleted: false,
    }
    const { number: _number, ...rest } = task
    const doc = { ...rest, type: "doc", title: "Onboarding" }
    expect(refLabel(task, "engineering")).toBe("#34")
    expect(refLabel(task, "ops")).toBe("engineering#34")
    expect(refLabel(doc, "engineering")).toBe("Onboarding")
    expect(refLabel(doc, null)).toBe("engineering/Onboarding")
    expect(refLabel({ id: "x" as EntityId, restricted: true, deleted: false }, null)).toBeNull()
    // A folder chip reads as a doc's does; a project's is its name wherever it shows.
    const folder = { ...rest, type: "folder", title: "Guides" }
    expect(refLabel(folder, "engineering")).toBe("Guides")
    expect(refLabel(folder, "ops")).toBe("engineering/Guides")
    const project = { ...rest, type: "project", title: "Engineering" }
    expect(refLabel(project, "engineering")).toBe("Engineering")
    expect(refLabel(project, null)).toBe("Engineering")
    expect(refLabel({ ...project, deleted: true }, null)).toBeNull()
    expect(
      mentionRows([hit("t1", "task", "Fix", "/p/engineering/t/34")], "engineering")[0],
    ).toMatchObject({ detail: "#34" })
    expect(mentionRows([hit("t1", "task", "Fix", "/p/engineering/t/34")])[0]).toMatchObject({
      detail: "engineering#34",
    })
  })
})
