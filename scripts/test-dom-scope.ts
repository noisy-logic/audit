/**
 * `bun test` preload (bunfig.toml): scopes happy-dom to the test files that ask for it.
 *
 * Every test file runs in one process with one global scope. A browser test installs happy-dom by
 * importing `packages/web-core/test/dom.ts` (by a path ending in `/test/dom.ts`), which replaces
 * `Blob`, `File`, `Response`, `fetch`, `URL`, `crypto`… with the DOM's own; a module runs once per
 * process, so without this they stayed for every file after it, and server tests that ran later
 * read zips and uploads through happy-dom's `Blob` and called the component tests' stand-in
 * `fetch` (which file ran first depends on the directory walk, so CI failed only sometimes).
 *
 * Each test file gets a first import of its own, `test-scope:<path>`, evaluated before the rest of
 * the file (its imports, top-level code and `beforeAll` included): files that import `test/dom.ts`
 * enter the DOM, every other file leaves it. It also sets the file's time limit, which Bun keeps per
 * file; a file's own `setDefaultTimeout` still wins. And it registers the page's clean-up after each
 * test (`onPageCleanup` in `dom-env.ts`): Bun keeps an `afterEach` per file too, so one registered
 * by a shared module ran only for the first file that loaded it.
 *
 * The Solid kit's sources are JSX for Solid, not React; its import registers their compiler and
 * the browser builds of `solid-js`, and its test files are compiled here after the prefix.
 */
import { plugin } from "bun"
import { join } from "node:path"
import { compileSolid, isSolidSource } from "../packages/kit/test/solid-compile.ts"

const DOM_ENV = join(import.meta.dir, "../packages/web-core/test/dom-env.ts")
const SCOPE = "test-scope:"
/** Creating a file's database takes longer than Bun's 5 s when the machine is busy. */
const TIME_LIMIT = `import { setDefaultTimeout } from "bun:test"; setDefaultTimeout(20_000);`
const USES_DOM = /(\/test\/|["']\.\/)dom\.ts["']/

plugin({
  name: "test-dom-scope",
  setup(build) {
    build.onLoad({ filter: /\.test\.tsx?$/ }, async ({ path }) => {
      const source = await Bun.file(path).text()
      // On the first line, so stack traces keep their line numbers.
      const contents = `import ${JSON.stringify(SCOPE + path)};${source}`
      if (isSolidSource(path)) return { contents: await compileSolid(contents, path), loader: "ts" }
      return { contents, loader: path.endsWith(".tsx") ? "tsx" : "ts" }
    })
    build.onResolve({ filter: /^test-scope:/ }, ({ path }) => ({
      path: path.slice(SCOPE.length),
      namespace: "test-scope",
    }))
    build.onLoad({ filter: /.*/, namespace: "test-scope" }, async ({ path }) => {
      const usesDom = USES_DOM.test(await Bun.file(path).text())
      const scope = usesDom
        ? `import { afterEach } from "bun:test"; import { cleanPage, enterDom } from ${JSON.stringify(DOM_ENV)}; enterDom(); afterEach(cleanPage);`
        : `if ("happyDOM" in globalThis) (await import(${JSON.stringify(DOM_ENV)})).leaveDom();`
      return { contents: `${TIME_LIMIT}${scope}`, loader: "js" }
    })
  },
})
