import { describe, expect, test } from "bun:test"
import { canonicalProjectHref } from "./project-path.ts"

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
