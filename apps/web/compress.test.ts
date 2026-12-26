import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { brotliDecompressSync, gunzipSync } from "node:zlib"
import { compressDist } from "./compress.ts"

const dist = mkdtempSync(join(tmpdir(), "audit-compress-"))
afterAll(() => rmSync(dist, { recursive: true, force: true }))

test("text files of 1 KB or more get brotli and gzip copies; small and binary files none", async () => {
  mkdirSync(join(dist, "assets"))
  const script = `export const a = ${JSON.stringify("x".repeat(4000))}\n`
  writeFileSync(join(dist, "assets", "app-1.js"), script)
  writeFileSync(join(dist, "index.html"), "<!doctype html>")
  writeFileSync(join(dist, "assets", "font-1.woff2"), new Uint8Array(4096))
  // Random bytes do not get smaller: no copy is kept.
  writeFileSync(join(dist, "assets", "noise-1.js"), crypto.getRandomValues(new Uint8Array(4096)))

  expect(await compressDist(dist)).toBe(1)
  const br = await Bun.file(join(dist, "assets", "app-1.js.br")).bytes()
  expect(brotliDecompressSync(br).toString()).toBe(script)
  const gz = await Bun.file(join(dist, "assets", "app-1.js.gz")).bytes()
  expect(gunzipSync(gz).toString()).toBe(script)
  for (const missing of ["index.html.br", "assets/font-1.woff2.br", "assets/noise-1.js.br"]) {
    expect(await Bun.file(join(dist, missing)).exists()).toBe(false)
  }
})
