import { expect, test } from "bun:test"
import { Glob } from "bun"
import { join } from "node:path"

/**
 * Every time on every screen is in the person's profile time zone, through `time.ts`. A date
 * formatted anywhere else would follow the device's zone: this finds `toLocale…String`, the
 * device's clock fields (`getHours`, `getDate`…) and an `Intl.DateTimeFormat` that names no zone,
 * in the interface's sources outside `time.ts`: the app, its packages and the components' web
 * code. A formatter with an explicit `timeZone` (a day read in UTC, a template's clock in the
 * profile's zone) is fine; a cache of formatters takes the zone as an argument of its own.
 */
const ROOT = join(import.meta.dir, "../../..")
const SOURCES = [
  "apps/web/src/**/*.{ts,tsx}",
  "packages/{web-core,kit,editor}/src/**/*.{ts,tsx}",
  "components/*/src/web/**/*.{ts,tsx}",
  "components/*/src/web.tsx",
]
const HELPER = "packages/web-core/src/time.ts"

const DEVICE_CLOCK =
  /\.(?:toLocaleString|toLocaleDateString|toLocaleTimeString|toDateString|toTimeString|getHours|getMinutes|getDate|getDay|getMonth|getFullYear|setHours|setMinutes|setDate|setMonth|setFullYear)\(/g
const FORMATTER = /new Intl\.DateTimeFormat\(|Intl\.DateTimeFormat\(\)/g

/** The text of the call that starts at `start` (its opening parenthesis), up to its closing one. */
const callAt = (source: string, start: number): string => {
  let depth = 0
  for (let index = source.indexOf("(", start); index < source.length; index++) {
    const char = source[index]
    if (char === "(") depth++
    else if (char === ")" && --depth === 0) return source.slice(start, index + 1)
  }
  return source.slice(start)
}

test("no date is formatted or read on the device's clock outside time.ts", async () => {
  const found: string[] = []
  for (const pattern of SOURCES) {
    for await (const path of new Glob(pattern).scan(ROOT)) {
      if (/\.test\.tsx?$|\.gen\.ts$/.test(path) || path === HELPER) continue
      const source = await Bun.file(join(ROOT, path)).text()
      const line = (index: number) => source.slice(0, index).split("\n").length
      for (const match of source.matchAll(DEVICE_CLOCK)) {
        found.push(`${path}:${line(match.index)} ${match[0]}`)
      }
      for (const match of source.matchAll(FORMATTER)) {
        if (!/\btimeZone\b/.test(callAt(source, match.index))) {
          found.push(`${path}:${line(match.index)} ${match[0]} without a timeZone`)
        }
      }
    }
  }
  expect(found).toEqual([])
})
