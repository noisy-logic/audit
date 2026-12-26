import { describe, expect, test } from "bun:test"
import { checkClasses, checkCss, checkRepository, checkScript } from "../style-check.ts"

describe("style check", () => {
  test("refuses values off the scales", () => {
    expect(checkClasses("h-[37px]")).toHaveLength(1)
    expect(checkClasses("bg-[#ffffff]")).toHaveLength(1)
    expect(checkClasses("hover:bg-red-500")).toHaveLength(1)
    expect(checkClasses("rounded-2xl")).toHaveLength(1)
    expect(checkClasses("rounded")).toHaveLength(1)
    expect(checkClasses("text-4xl")).toHaveLength(1)
    expect(checkClasses("shadow-md")).toHaveLength(1)
    expect(checkClasses("p-2.75")).toHaveLength(1)
    expect(checkClasses("font-bold")).toHaveLength(1)
    expect(checkClasses("btn-primary h-8")).toHaveLength(1)
  })

  test("accepts the tokens, the scales and token-based arbitrary values", () => {
    expect(
      checkClasses(
        "h-9 px-3 rounded-lg rounded-t-xl text-base text-fg-subtle bg-surface ring-1 ring-line shadow-xs max-h-(--sheet-max) w-(--kb-popper-anchor-width) h-6.5 md:hover:bg-tint aria-[current=page]:bg-tint",
      ),
    ).toEqual([])
    expect(checkClasses("btn-primary h-10 pointer-coarse:min-h-11")).toEqual([])
  })

  test("refuses a border together with a shadow, unless they never apply together", () => {
    expect(checkClasses("border border-line shadow-xs")).toEqual([
      "border with a shadow: draw the edge with a ring",
    ])
    expect(checkClasses("border-b md:shadow-lg")).toHaveLength(1)
    expect(checkClasses("md:border-s max-md:shadow-lg")).toEqual([])
  })

  test("refuses colour transitions, so hovers stay instant", () => {
    expect(checkClasses("transition-colors hover:bg-tint")).toHaveLength(1)
    expect(checkClasses("transition-transform active:scale-98")).toEqual([])
  })

  test("reads class lists in scripts, each branch of a conditional on its own", () => {
    const script = `
      const a = cx("ring-1 shadow-lg", open ? "border-e" : "border-0")
      const b = cx("absolute", open ? "ring-1 shadow-lg" : "border-e")
      const c = { color: "#ff0000" }
      const d = "Every transition and animation off"
      const e = "Moved web#131 and été#123 to Done"
    `
    const problems = checkScript("x.tsx", script)
    expect(problems.map((problem) => [problem.line, problem.message])).toEqual([
      [2, "border with a shadow: draw the edge with a ring"],
      [4, "`#ff0000`: colour outside the tokens"],
    ])
  })

  test("refuses colour literals outside the token file, and borders with shadows in CSS", () => {
    const css =
      ".a { color: #fff; }\n.b { border: 1px solid var(--line); box-shadow: var(--shadow-xs); }\n.c { color: white; }"
    expect(checkCss("packages/kit/src/extra.css", css).map((problem) => problem.line)).toEqual([
      1, 2, 3,
    ])
    expect(checkCss("packages/kit/src/tokens.css", ":root { --surface: oklch(1 0 0); }")).toEqual(
      [],
    )
    expect(checkCss("x.css", "/* never `#fff` */ .a { transition: transform 150ms; }")).toEqual([])
    expect(checkCss("x.css", ".a { transition: background-color 150ms; }")).toHaveLength(1)
  })

  test("the kit and the packages that use it pass", async () => {
    expect(await checkRepository()).toEqual([])
  })
})
