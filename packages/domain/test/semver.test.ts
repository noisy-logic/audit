/**
 * The engine check agrees with npm's semver (Bun.semver) on the ranges manifests use.
 */
import { expect, test } from "bun:test"
import { parseRange, parseVersion, satisfies } from "@audit/domain/components/semver"

const ranges = [
  ">=3.0.0 <4",
  ">=2.0.0",
  "^2.1.0",
  "^0.2.3",
  "^0.0.3",
  "~2.1.0",
  "~2",
  "2.x",
  "2.1.x",
  "*",
  "2.1.0",
  "=2.1.0",
  ">2.1",
  "<=2.1",
  "<3",
  "1.0.0 - 2.1.0",
  "^1.0.0 || ^3.0.0",
  ">= 2.0.0 < 3.0.0",
  ">=3.0.0-beta.1 <4",
]

const versions = [
  "0.2.3",
  "0.2.9",
  "0.3.0",
  "0.0.3",
  "0.0.4",
  "1.5.0",
  "2.0.0",
  "2.1.0",
  "2.1.5",
  "2.2.0",
  "2.9.9",
  "3.0.0",
  "3.0.0-beta.1",
  "3.0.0-beta.2",
  "3.0.0-alpha",
  "3.4.1",
  "4.0.0",
  "4.0.0-rc.1",
]

test("ranges match as npm's semver matches them", () => {
  const mismatches: Array<string> = []
  for (const range of ranges) {
    const parsed = parseRange(range)
    expect(parsed).not.toBeNull()
    for (const version of versions) {
      const ours = satisfies(parseVersion(version)!, parsed!)
      if (ours !== Bun.semver.satisfies(version, range)) mismatches.push(`${version} ${range}`)
    }
  }
  expect(mismatches).toEqual([])
})

test("malformed versions and ranges are refused", () => {
  for (const version of ["1", "1.0", "01.0.0", "1.0.0.0", "v1.0.0", ""]) {
    expect(parseVersion(version)).toBeNull()
  }
  for (const range of ["", "whenever", ">>1.0.0", "1.0.0 -", "^"]) {
    expect(parseRange(range)).toBeNull()
  }
})
