import { describe, expect, test } from "bun:test"
import {
  displayTaskRef,
  findTaskRefs,
  itemRef,
  parseItemRef,
  parseProjectScope,
  parseTaskRef,
  taskRef,
} from "@audit/domain/projects/refs"
import {
  isSlug,
  nextFreeSlug,
  SLUG_MAX,
  slugify,
  slugPartAtWord,
} from "@audit/domain/projects/slug"

describe("slugify", () => {
  test("Latin letters lose their accents and case", () => {
    expect(slugify("São Paulo")).toBe("sao-paulo")
    expect(slugify("Engineering")).toBe("engineering")
    expect(slugify("Crème brûlée & Co.")).toBe("creme-brulee-co")
    expect(slugify("Straße Ærø Łódź")).toBe("strasse-aero-lodz")
  })

  test("letters and digits of other scripts stay as they are", () => {
    expect(slugify("Проект Альфа")).toBe("проект-альфа")
    expect(slugify("開発チーム 2")).toBe("開発チーム-2")
    expect(slugify("हिन्दी टीम")).toBe("हिन्दी-टीम")
    expect(slugify("Ελληνικά")).toBe("ελληνικά")
  })

  test("right-to-left names keep their letters and lose direction marks", () => {
    expect(slugify("فريق التصميم")).toBe("فريق-التصميم")
    expect(slugify("צוות \u200fפיתוח")).toBe("צוות-פיתוח")
    expect(slugify("مشروع ٣")).toBe("مشروع-٣")
  })

  test("a name without letters or digits gives `project`", () => {
    expect(slugify("🚀🔥")).toBe("project")
    expect(slugify("--- ...")).toBe("project")
    expect(slugify("🚀 Launch 🚀")).toBe("launch")
  })

  test("everything else becomes one dash, none at the ends", () => {
    expect(slugify("  Q3 / Q4 -- roadmap!! ")).toBe("q3-q4-roadmap")
    expect(slugify("a_b.c")).toBe("a-b-c")
  })

  test("at most 60 characters, never ending in a dash", () => {
    const long = slugify(`${"a".repeat(59)} b`)
    expect(long).toBe("a".repeat(59))
    expect([...slugify("界".repeat(80))]).toHaveLength(SLUG_MAX)
  })

  test("a slug is its own slug", () => {
    for (const name of ["São Paulo", "開発チーム 2", "فريق التصميم", "🚀", "x".repeat(90)]) {
      expect(isSlug(slugify(name))).toBe(true)
    }
    expect(isSlug("Engineering")).toBe(false)
    expect(isSlug("-a")).toBe(false)
  })
})

describe("slugPartAtWord", () => {
  test("a long name is cut after its last whole word", () => {
    const name = "Coordenação de lançamentos internacionais e integrações regionais"
    expect(slugPartAtWord(name)).toBe("coordenacao-de-lancamentos-internacionais-e-integracoes")
    expect(slugPartAtWord("short name")).toBe("short-name")
    expect([...slugPartAtWord("x".repeat(80))].length).toBe(SLUG_MAX)
  })
})

describe("nextFreeSlug", () => {
  test("takes the next free number", () => {
    const taken = new Set(["engineering", "engineering-2"])
    expect(nextFreeSlug("engineering", (slug) => taken.has(slug))).toBe("engineering-3")
    expect(nextFreeSlug("design", (slug) => taken.has(slug))).toBe("design")
  })

  test("the suffix fits within the length", () => {
    const base = "a".repeat(SLUG_MAX)
    const next = nextFreeSlug(base, (slug) => slug === base)
    expect(next).toBe(`${"a".repeat(SLUG_MAX - 2)}-2`)
    expect(isSlug(next)).toBe(true)
  })
})

describe("refs", () => {
  test("write the canonical forms", () => {
    expect(taskRef("engineering", 34)).toBe("engineering#34")
    expect(itemRef("engineering", "Guides/Onboarding")).toBe("engineering/Guides/Onboarding")
    expect(displayTaskRef("engineering", 34, "engineering")).toBe("#34")
    expect(displayTaskRef("engineering", 34, "design")).toBe("engineering#34")
    // A reader who may not see the project gets no slug: the task keeps its number only.
    expect(displayTaskRef(null, 34, "design")).toBe("#34")
  })

  test("read a task in any case and with accents", () => {
    expect(parseTaskRef("engineering#34")).toEqual({ slug: "engineering", number: 34 })
    expect(parseTaskRef("São-Paulo#7")).toEqual({ slug: "sao-paulo", number: 7 })
    expect(parseTaskRef("проект#2")).toEqual({ slug: "проект", number: 2 })
  })

  test("`#34` needs the project the text belongs to", () => {
    expect(parseTaskRef("#34")).toBeNull()
    expect(parseTaskRef("#34", "engineering")).toEqual({ slug: "engineering", number: 34 })
  })

  test("refuse what is not a task", () => {
    for (const text of [
      "owner/repo#34",
      "engineering#034",
      "engineering#",
      "engineering#3a",
      "ENG-34",
    ]) {
      expect(parseTaskRef(text, "engineering")).toBeNull()
    }
  })

  test("read an item path and a project scope", () => {
    expect(parseItemRef("Engineering/Guides/Onboarding")).toEqual({
      slug: "engineering",
      path: "Guides/Onboarding",
    })
    expect(parseItemRef("Onboarding")).toBeNull()
    expect(parseProjectScope("engineering#3")).toEqual({
      slug: "engineering",
      kind: "task",
      rest: "3",
    })
    expect(parseProjectScope("engineering/onb")).toEqual({
      slug: "engineering",
      kind: "item",
      rest: "onb",
    })
    expect(parseProjectScope("engineering")).toBeNull()
  })
})

describe("findTaskRefs", () => {
  const found = (text: string, project?: string) =>
    findTaskRefs(text, project).map(({ slug, number }) => `${slug}#${number}`)

  test("finds refs where GitHub would", () => {
    expect(found('See engineering#34, (Design#2) and "ops#7".')).toEqual([
      "engineering#34",
      "design#2",
      "ops#7",
    ])
  })

  test("leaves GitHub's own refs, words and colours alone", () => {
    expect(found("owner/repo#34 e.g.x#3 x#3y #343434abc engineering#34/x", "engineering")).toEqual(
      [],
    )
  })

  test("`#34` names a task only inside a project", () => {
    expect(found("fixes #34")).toEqual([])
    expect(found("fixes #34", "engineering")).toEqual(["engineering#34"])
  })
})
