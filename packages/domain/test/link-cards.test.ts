/**
 * What the host keeps of a card a component answered: bounded in size whatever the component
 * sends, and without characters that hide or reorder what a reader sees.
 */
import { describe, expect, test } from "bun:test"
import { LINK_CARD_MAX_CHARS, normalizeCard } from "@audit/domain/components/links"

const avatar = (at: number) => `https://avatars.example/${String(at).padStart(1990, "a")}`

describe("link cards", () => {
  test("a card at every limit at once still fits the bound, losing list entries first", () => {
    const card = normalizeCard(
      {
        kind: "issue",
        title: "t".repeat(5_000),
        subtitle: "s".repeat(5_000),
        url: `https://git.example/${"p".repeat(1_900)}`,
        people: Array.from({ length: 50 }, (_, at) => ({
          name: "n".repeat(500),
          avatarUrl: avatar(at),
          role: "r".repeat(500),
        })),
        labels: Array.from({ length: 50 }, () => ({ name: "l".repeat(500), color: "#ff0000" })),
        fields: Array.from({ length: 50 }, () => ({
          label: "f".repeat(500),
          value: "v".repeat(5_000),
        })),
      },
      (url) => url,
    )!
    expect(JSON.stringify(card).length).toBeLessThanOrEqual(LINK_CARD_MAX_CHARS)
    expect(card.title).toHaveLength(300)
    expect(card.people!.length).toBeGreaterThan(0)
    expect(card.people!.length).toBeLessThan(10)
  })

  test("texts lose control characters and the marks that reorder or hide text", () => {
    const card = normalizeCard(
      {
        kind: "is\u0000sue",
        title: "Fix \u202ecod.exe\u202c\u200b login\u0007",
        url: "https://git.example/1",
        icon: "<svg onload=x>",
        status: { label: "Op\u2066en", tone: "open" },
        labels: [{ name: "\u200f" }, { name: "bug\u001b[31m" }],
      },
      (url) => url,
    )
    expect(card).toEqual({
      kind: "issue",
      title: "Fix cod.exe login",
      url: "https://git.example/1",
      status: { label: "Open", tone: "open" },
      labels: [{ name: "bug[31m" }],
    })
    // A family emoji keeps its joiners.
    expect(
      normalizeCard({ title: "👨\u200d👩\u200d👧", url: "https://x.example" }, String)?.title,
    ).toBe("👨\u200d👩\u200d👧")
  })
})
