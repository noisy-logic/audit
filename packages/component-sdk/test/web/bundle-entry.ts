/**
 * Bundles one component entry for the browser, as the builder does, in a process of its own:
 * inside `bun test` the test runner's own module plugins take `.tsx` files first.
 * `bun bundle-entry.ts <entry> <out.js>`.
 */
import { writeFile } from "node:fs/promises"
import { bundle } from "../../src/build.ts"

const [entry, out] = Bun.argv.slice(2)
const [built] = await bundle(entry!, "browser")
await writeFile(out!, built!.content)
