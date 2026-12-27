/**
 * Bundles, for each import name given, an entry that imports it, as the builder does, and prints
 * what came of each as JSON: the bundle's code, or the build's error. In a process of its own (see
 * `bundle-entry.ts`). `bun bundle-imports.ts <dir> <spec>…`, the entries written into `<dir>`.
 */
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { bundle } from "../../src/build.ts"

const [dir, ...specs] = Bun.argv.slice(2)
const results = await Promise.all(
  specs.map(async (spec, index) => {
    const entry = join(dir!, `entry-${index}.ts`)
    await writeFile(entry, `import * as m from ${JSON.stringify(spec)}\nconsole.log(m)\n`)
    try {
      const files = await bundle(entry, "browser")
      return { spec, code: files.map((file) => new TextDecoder().decode(file.content)).join("\n") }
    } catch (error) {
      return { spec, error: error instanceof Error ? error.message : String(error) }
    }
  }),
)
console.log(JSON.stringify(results))
