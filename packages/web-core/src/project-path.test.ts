import { describe, expect, test } from "bun:test"
import { canonicalProjectHref } from "./project-path.ts"

describe("canonicalProjectHref", () => {
  test.each<[string, string | null]>([
    ["/p/qaxr/t/1", "/p/QAXR/t/1"],
    ["/p/Eng/board?task=4&comment=c1#top", "/p/ENG/board?task=4&comment=c1#top"],
    ["/p/eng/docs/abc", "/p/ENG/docs/abc"],
    ["/p/ENG", "/p/ENG/board"],
    ["/p/ENG/", "/p/ENG/board"],
    ["/p/eng", "/p/ENG/board"],
    ["/p/ENG/t/1", null],
    ["/p/ENG/list?status=todo", null],
    ["/projects", null],
  ])("%s", (href, expected) => {
    expect(canonicalProjectHref(href)).toBe(expected)
  })
})
