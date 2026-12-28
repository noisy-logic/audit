import { describe, expect, test } from "bun:test"
import { bumpsOf, nextVersion, refusals, unbumped } from "./check-engines.ts"

describe("the version the pending changesets lead to", () => {
  test("is the largest bump of any @audit package, all moving together", () => {
    const bumps = [
      ...bumpsOf('---\n"@audit/server": minor\n---\n\nAdds a thing.'),
      ...bumpsOf("---\n'@audit/editor': major\n\"@audit/web\": patch\n---\n\nBreaks a thing."),
      ...bumpsOf("No front matter."),
    ]
    expect(bumps).toEqual(["minor", "major", "patch"])
    expect(nextVersion("2.1.0", bumps)).toBe("3.0.0")
    expect(nextVersion("2.1.3", ["patch", "minor"])).toBe("2.2.0")
    expect(nextVersion("2.1.3", [])).toBe("2.1.3")
  })

  test("a bundled component that refuses it fails the check, naming its range", () => {
    expect(refusals("3.0.0", [{ id: "mail", range: ">=2.1.0 <3" }])).toEqual([
      'mail: engines.audit ">=2.1.0 <3" refuses audit 3.0.0',
    ])
    expect(refusals("3.0.0", [{ id: "mail", range: ">=2.1.0 <4" }])).toEqual([])
    expect(refusals("2.2.0", [{ id: "odd", range: "not a range" }])).toHaveLength(1)
  })
})

test("a component that changed since the last release needs a higher version", () => {
  const mail = { id: "mail", version: "0.2.0", released: "0.2.0", changed: true }
  expect(unbumped("v3.0.0", [mail])).toEqual([
    "mail: changed since v3.0.0, but is still 0.2.0; raise it in audit-component.json",
  ])
  expect(unbumped("v3.0.0", [{ ...mail, version: "0.2.1" }])).toEqual([])
  expect(unbumped("v3.0.0", [{ ...mail, changed: false }])).toEqual([])
  // New since the release: nobody has it yet.
  expect(unbumped("v3.0.0", [{ ...mail, released: null }])).toEqual([])
})
