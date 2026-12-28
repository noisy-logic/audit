import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

/**
 * Why the Firefox at `PW_FIREFOX` cannot run the engines spec, or `undefined` when it can.
 *
 * Playwright drives Firefox through a protocol patched into each of its builds (Juggler), and a
 * build of another revision than the one this Playwright was made with refuses it as it starts.
 * Nix's browsers (`flake.nix`) can lag behind the Playwright in `bun.lock`; WebKit and Chromium
 * still start then, Firefox does not. Without `PW_FIREFOX` (CI) Playwright runs the build it
 * installed itself, which always fits.
 */
export const firefoxMisfit = (): string | undefined => {
  const path = process.env.PW_FIREFOX
  if (path === undefined || path === "") return undefined
  const require = createRequire(import.meta.url)
  const core = dirname(
    createRequire(require.resolve("@playwright/test")).resolve("playwright-core/package.json"),
  )
  const { browsers } = JSON.parse(readFileSync(join(core, "browsers.json"), "utf8")) as {
    readonly browsers: ReadonlyArray<{ readonly name: string; readonly revision: string }>
  }
  const wanted = browsers.find((browser) => browser.name === "firefox")?.revision
  const built = /firefox-(\d+)\//.exec(path)?.[1]
  return built === wanted
    ? undefined
    : `Firefox ${built ?? "of unknown revision"} at PW_FIREFOX is not revision ${wanted}, the one this Playwright drives; it cannot start here. CI installs the matching build and runs it.`
}
