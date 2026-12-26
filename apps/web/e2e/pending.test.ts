import { expect, test } from "bun:test"
import { join } from "node:path"
import { PENDING_SPECS } from "./pending.ts"

test("every pending spec exists, once", async () => {
  const missing: Array<string> = []
  for (const spec of PENDING_SPECS) {
    if (!(await Bun.file(join(import.meta.dir, spec)).exists())) missing.push(spec)
  }
  expect(missing).toEqual([])
  expect(new Set(PENDING_SPECS).size).toBe(PENDING_SPECS.length)
})
