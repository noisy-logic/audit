import { describe, expect, test } from "bun:test"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { canonicalProjectHref, projectSwitcher } from "./project-path.ts"

describe("canonicalProjectHref", () => {
  test.each<[string, string | null]>([
    ["/p/Engineering/t/1", "/p/engineering/t/1"],
    ["/p/Eng/board?task=4&comment=c1#top", "/p/eng/board?task=4&comment=c1#top"],
    ["/p/S%C3%A3o-Paulo/docs/abc", "/p/sao-paulo/docs/abc"],
    ["/p/engineering", "/p/engineering/board"],
    ["/p/engineering/", "/p/engineering/board"],
    ["/p/%D0%BF%D1%80%D0%BE%D0%B5%D0%BA%D1%82/t/1", null],
    ["/p/engineering/t/1", null],
    ["/p/engineering/list?status=todo", null],
    ["/projects", null],
  ])("%s", (href, expected) => {
    expect(canonicalProjectHref(href)).toBe(expected)
  })
})

describe("projectSwitcher", () => {
  const project = (slug: string | null, name: string | null, more: Partial<ProjectSummary> = {}) =>
    ({
      id: `id-${slug}`,
      slug,
      name,
      metadataOnly: false,
      status: "active",
      ...more,
    }) as ProjectSummary
  const projects = [
    project("engineering", "Engineering"),
    project("ops", "Operations"),
    project(null, null, { metadataOnly: true }),
  ]

  test("lists the projects the person may open, found by their slugs, not those only known to exist", () => {
    expect(projectSwitcher(projects, null).siblings).toEqual([
      {
        id: "id-engineering",
        label: "Engineering",
        keywords: "engineering",
        href: "/p/engineering/board",
      },
      { id: "id-ops", label: "Operations", keywords: "ops", href: "/p/ops/board" },
    ])
  })

  test("jumps to a task by its ref, and by its number inside the open project", () => {
    const { jumpTo } = projectSwitcher(projects, "ops")
    expect(jumpTo("Engineering#34")?.href).toBe("/p/engineering/t/34")
    expect(jumpTo("#7")).toMatchObject({ label: "ops#7", href: "/p/ops/t/7" })
    expect(jumpTo("unknown#1")).toBeUndefined()
    expect(projectSwitcher(projects, null).jumpTo("#7")).toBeUndefined()
  })
})
