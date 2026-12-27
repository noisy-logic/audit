import "../../../packages/web-core/test/dom.ts"
import { expect, test } from "bun:test"
import { join } from "node:path"

// Loaded after the DOM test helper registers the Lingui macro stand-in.
const { pageTexts, translatePage } = await import("./texts.ts")

const page = new DOMParser().parseFromString(
  await Bun.file(join(import.meta.dir, "../index.html")).text(),
  "text/html",
)
const marked = [...page.querySelectorAll<HTMLElement>("[data-text]")]
const shown = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim()

test("index.html holds every text of the page in English, as the catalogs know it", () => {
  const texts = pageTexts()
  expect(marked.map((element) => element.dataset["text"]).toSorted()).toEqual(
    Object.keys(texts).toSorted(),
  )
  for (const element of marked) expect(shown(element)).toBe(texts[element.dataset["text"] ?? ""]!)
})

test("every text is replaced in the reader's language", () => {
  const document = page.cloneNode(true) as Document
  translatePage(
    document,
    Object.fromEntries(Object.keys(pageTexts()).map((key) => [key, `«${key}»`])),
  )
  for (const element of document.querySelectorAll<HTMLElement>("[data-text]")) {
    expect(element.textContent).toBe(`«${element.dataset["text"]}»`)
  }
  // Links keep where they go.
  expect([...document.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([
    "/api/openapi.json",
    "/healthz",
  ])
})
