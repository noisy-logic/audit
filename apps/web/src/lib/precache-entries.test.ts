import { describe, expect, test } from "bun:test"
import { catalogUrl, precacheEntries } from "./precache-entries.ts"

const manifest = [
  { url: "index.html", revision: "1" },
  { url: "assets/index-a1.js", revision: null },
  { url: "assets/locale-en-B2c.js", revision: null },
  { url: "assets/locale-es-C3d.js", revision: null },
  { url: "assets/locale-pt-BR-D4e.js", revision: null },
]
const urls = (entries: ReturnType<typeof precacheEntries>) =>
  entries.map((entry) => (typeof entry === "string" ? entry : entry.url))

describe("service worker precache list", () => {
  test("keeps the shell and only the reader's catalog", () => {
    expect(urls(precacheEntries(manifest, ["pt-PT", "en"]))).toEqual([
      "index.html",
      "assets/index-a1.js",
      "assets/locale-pt-BR-D4e.js",
    ])
    expect(urls(precacheEntries(manifest, ["de"]))).toContain("assets/locale-en-B2c.js")
  })

  test("finds a language's catalog for the page's message", () => {
    expect(catalogUrl(manifest, "es")).toBe("assets/locale-es-C3d.js")
    expect(catalogUrl(manifest, "pt-BR")).toBe("assets/locale-pt-BR-D4e.js")
    expect(catalogUrl(manifest, "fr")).toBeUndefined()
  })
})
