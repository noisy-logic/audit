import { describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import {
  circularChunks,
  lazyLibrariesInShell,
  measureCatalogs,
  measurePages,
  measureShell,
  shellAssets,
} from "./check-bundle.ts"

const html = `<!doctype html><html><head>
<script src="/theme-init.js"></script>
<script type="module" crossorigin src="/assets/index-a.js"></script>
<link rel="modulepreload" crossorigin href="/assets/vendor-b.js">
<link rel="modulepreload" crossorigin href="/assets/vendor-b.js">
<link rel="stylesheet" crossorigin href="/assets/index-c.css">
<link rel="icon" href="/favicon.svg">
<link rel="manifest" href="/manifest.webmanifest">
<script src="https://cdn.example.com/x.js"></script>
<script src="//cdn.example.com/y.js"></script>
</head></html>`

describe("app shell budget", () => {
  test("the shell is the scripts, module preloads and stylesheets index.html loads up front", () => {
    expect(shellAssets(html)).toEqual([
      "/theme-init.js",
      "/assets/index-a.js",
      "/assets/vendor-b.js",
      "/assets/index-c.css",
    ])
  })

  test("each shell file counts at its gzipped size, the HTML included", async () => {
    const dist = await mkdtemp(join(tmpdir(), "audit-bundle-"))
    try {
      await mkdir(join(dist, "assets"))
      const files: Record<string, string> = {
        "index.html": html,
        "theme-init.js": "document.documentElement.dataset.theme = 'light'",
        "assets/index-a.js": "console.log('entry')".repeat(50),
        "assets/vendor-b.js": "export const vendor = 1",
        "assets/index-c.css": "body { color: red }",
        "assets/lazy-route.js": "never in the shell".repeat(1000),
      }
      for (const [path, content] of Object.entries(files))
        await Bun.write(join(dist, path), content)
      const measured = await measureShell(dist)
      expect(measured.map((asset) => asset.path)).toEqual([
        "/index.html",
        "/theme-init.js",
        "/assets/index-a.js",
        "/assets/vendor-b.js",
        "/assets/index-c.css",
      ])
      const entry = measured.find((asset) => asset.path === "/assets/index-a.js")
      expect(entry?.gzipBytes).toBe(
        gzipSync(files["assets/index-a.js"] ?? "", { level: 9 }).byteLength,
      )
    } finally {
      await rm(dist, { recursive: true, force: true })
    }
  })

  test("catalogs are measured apart from the shell, one per language", async () => {
    const dist = await mkdtemp(join(tmpdir(), "audit-bundle-"))
    try {
      await Bun.write(join(dist, "assets/locale-es-x1.js"), "export const messages = {}")
      await Bun.write(join(dist, "assets/locale-en-x2.js"), "export const messages = {}")
      await Bun.write(join(dist, "assets/index-a.js"), "console.log(1)")
      const paths = (await measureCatalogs(dist)).map((asset) => asset.path)
      expect(paths).toEqual(["/assets/locale-en-x2.js", "/assets/locale-es-x1.js"])
    } finally {
      await rm(dist, { recursive: true, force: true })
    }
  })

  test("a reference to a file the build did not write fails the check", async () => {
    const dist = await mkdtemp(join(tmpdir(), "audit-bundle-"))
    try {
      await Bun.write(join(dist, "index.html"), '<script type="module" src="/assets/gone.js">')
      await expect(measureShell(dist)).rejects.toThrow("/assets/gone.js")
    } finally {
      await rm(dist, { recursive: true, force: true })
    }
  })

  test("KaTeX, Mermaid or DOMPurify in a shell file fails the check; in a lazy chunk it does not", async () => {
    const dist = await mkdtemp(join(tmpdir(), "audit-bundle-"))
    try {
      await mkdir(join(dist, "assets"))
      const files: Record<string, string> = {
        "index.html":
          '<script type="module" src="/assets/index.js"></script><link rel="modulepreload" href="/assets/vendor.js">',
        "assets/index.js": 'import("./katex.js");throw new Error("KaTeX parse error: "+e)',
        "assets/vendor.js": 'h.addHook("uponSanitizeElement",f)',
        "assets/katex.js": "KaTeX parse error",
        "assets/mermaid.js": "Syntax error in text",
      }
      for (const [path, content] of Object.entries(files))
        await Bun.write(join(dist, path), content)
      const leaked = await lazyLibrariesInShell(dist, await measureShell(dist))
      expect(leaked).toEqual(["KaTeX in /assets/index.js", "DOMPurify in /assets/vendor.js"])

      await Bun.write(join(dist, "assets/index.js"), 'import("./katex.js")')
      await Bun.write(join(dist, "assets/vendor.js"), "export const vendor = 1")
      expect(await lazyLibrariesInShell(dist, await measureShell(dist))).toEqual([])
    } finally {
      await rm(dist, { recursive: true, force: true })
    }
  })
})

test("a page weighs all scripts it runs before it shows, not what it loads later", async () => {
  const dist = await mkdtemp(join(tmpdir(), "audit-bundle-"))
  try {
    await mkdir(join(dist, "assets"))
    const files: Record<string, string> = {
      "index.html": html,
      "assets/index-a.js": `import{a}from"./vendor-b.js";console.log(a)`,
      "assets/vendor-b.js": "export const a = 1",
      "assets/_app-f.js": `import"./vendor-b.js";import{m}from"./menu-m.js";m()`,
      "assets/menu-m.js": "export const m = () => {}",
      "assets/_app.board-x.js": `import{e}from"./editor-e.js";const later=()=>import("./later-l.js");e(later)`,
      "assets/editor-e.js": "export const e = 'an editor that came along'",
      "assets/later-l.js": "never counted".repeat(1000),
    }
    for (const [path, content] of Object.entries(files)) await Bun.write(join(dist, path), content)
    const size = (...names: ReadonlyArray<string>) =>
      names.reduce(
        (sum, name) => sum + gzipSync(files[`assets/${name}.js`] ?? "", { level: 9 }).byteLength,
        0,
      )
    const budget = 1
    const weights = await measurePages(dist, [
      { page: "Board", chunk: "_app.board-", framed: true, budget },
      { page: "Bare", chunk: "_app.board-", framed: false, budget },
      { page: "Gone", chunk: "_app.gone-", framed: true, budget },
    ])
    expect(weights.map(({ page, files }) => [page, files])).toEqual([
      ["Board", 6],
      ["Bare", 4],
      ["Gone", null],
    ])
    expect(weights[0]?.gzipBytes).toBe(
      size("index-a", "vendor-b", "_app-f", "menu-m", "_app.board-x", "editor-e"),
    )
  } finally {
    await rm(dist, { recursive: true, force: true })
  }
})

test("files that import each other in a circle are named, whatever loads later", async () => {
  const dist = await mkdtemp(join(tmpdir(), "audit-bundle-"))
  try {
    await mkdir(join(dist, "assets"))
    const files: Record<string, string> = {
      "page.js": `import{a}from"./a.js";a`,
      "a.js": `import{b}from"./b.js";import"./own.js";export const a=b`,
      "b.js": `import"./c.js";export const b=1`,
      "c.js": `import{a}from"./a.js";export const c=()=>a`,
      // A dynamic import back is no circle: it runs later.
      "own.js": `export const open=()=>import("./page.js")`,
    }
    for (const [name, text] of Object.entries(files))
      await Bun.write(join(dist, "assets", name), text)
    expect(await circularChunks(dist)).toEqual([["a.js", "b.js", "c.js"]])
  } finally {
    await rm(dist, { recursive: true, force: true })
  }
})
