/**
 * `bun test` support for the Solid kit (registered by the root preload, scripts/test-dom-scope.ts).
 *
 * Bun compiles JSX for React only, so the kit's `.tsx` files go through Solid's own compiler:
 * `babel-preset-solid` turns the JSX into DOM calls and keeps the types, which Bun then strips.
 * `solid-js` picks its server build under Bun (the `node` condition comes first), where `render`
 * and every reactive DOM API throw; its server builds re-export the browser development builds
 * instead, the same files Vite serves in the gallery. (A runtime `onResolve` does not run for
 * package imports, so the redirect happens on load.)
 */
import { transformAsync } from "@babel/core"
import { plugin } from "bun"
import { dirname, join } from "node:path"
// @ts-expect-error: the preset ships without types.
import solid from "babel-preset-solid"

const KIT = join(import.meta.dir, "..")
/** Kit sources compiled by Solid: the package and its gallery, tests included. */
export const isKitSource = (path: string) => path.startsWith(KIT + "/") && path.endsWith(".tsx")

export const compileSolid = async (source: string, path: string) => {
  const result = await transformAsync(source, {
    filename: path,
    babelrc: false,
    parserOpts: { plugins: ["jsx", "typescript"] },
    configFile: false,
    presets: [[solid, { generate: "dom", hydratable: false, dev: true }]],
    sourceMaps: "inline",
  })
  if (result?.code == null) throw new Error(`Solid could not compile ${path}`)
  return result.code
}

plugin({
  name: "solid-kit",
  setup(build) {
    build.onLoad({ filter: /\/solid-js\/(web\/|store\/)?dist\/server\.js$/ }, ({ path }) => ({
      contents: `export * from ${JSON.stringify(join(dirname(path), "dev.js"))}`,
      loader: "js",
    }))
    // Test files are compiled by the scope plugin, which also prefixes them (see its header).
    build.onLoad({ filter: /\/packages\/kit\/.*(?<!\.test)\.tsx$/ }, async ({ path }) => ({
      contents: await compileSolid(await Bun.file(path).text(), path),
      loader: "ts",
    }))
  },
})
