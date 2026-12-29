/**
 * `bun test` support for the Solid kit (registered by the root preload, scripts/test-dom-scope.ts).
 *
 * Bun compiles JSX for React only, so the kit's `.tsx` files go through Solid's own compiler:
 * `babel-preset-solid` turns the JSX into DOM calls and keeps the types, which Bun then strips.
 * `solid-js` picks its server build under Bun (the `node` condition comes first), where `render`
 * and every reactive DOM API throw; its server builds re-export the browser development builds
 * instead, the same files Vite serves in the gallery. (A runtime `onResolve` does not run for
 * package imports, so the redirect happens on load.)
 *
 * The web app's sources go through it too. They use Lingui's macro, which only runs at build time:
 * loaded here, it is web-core's runtime stand-in (`mock.module` does not reach modules this plugin
 * loads), where messages read as their English source.
 */
import { transformAsync } from "@babel/core"
import { plugin } from "bun"
import { dirname, join } from "node:path"
// @ts-expect-error: the preset ships without types.
import solid from "babel-preset-solid"

const KIT = join(import.meta.dir, "..")
const MACRO_STAND_IN = join(import.meta.dir, "../../web-core/test/lingui-macro.ts")
const WEB = join(import.meta.dir, "../../../apps/web")
const SDK_TESTS = join(import.meta.dir, "../../component-sdk/test")
const EXAMPLE = join(import.meta.dir, "../../../docs/components/example")
const COMPONENTS = join(import.meta.dir, "../../../components")
/**
 * Sources compiled by Solid: the kit and its gallery, the web app, the SDK's browser tests, the
 * example component and the components of this repository, tests included.
 */
export const isSolidSource = (path: string) =>
  [KIT, WEB, SDK_TESTS, EXAMPLE, COMPONENTS].some((root) => path.startsWith(root + "/")) &&
  path.endsWith(".tsx")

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
    build.onLoad({ filter: /\/@lingui\/core\/macro\/index\.mjs$/ }, () => ({
      contents: `export * from ${JSON.stringify(MACRO_STAND_IN)}`,
      loader: "js",
    }))
    // Test files are compiled by the scope plugin, which also prefixes them (see its header).
    build.onLoad(
      {
        filter:
          /\/(packages\/kit|apps\/web|packages\/component-sdk\/test|docs\/components\/example|components\/[\w-]+\/(?:src|test))\/.*(?<!\.test)\.tsx$/,
      },
      async ({ path }) => ({
        contents: await compileSolid(await Bun.file(path).text(), path),
        loader: "ts",
      }),
    )
  },
})
