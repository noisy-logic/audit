import { expect, test } from "bun:test"
import { library } from "../src/library.ts"
import { COMPONENT_NAMES } from "../src/names.ts"
import { SCHEMA } from "../src/schema.gen.ts"
import { isComponent, propOrder } from "../src/schema.ts"

test("the stored schema is the library's; regenerate it with `bun run --cwd packages/genui schema`", () => {
  expect(JSON.parse(JSON.stringify(SCHEMA))).toEqual(library.toJSONSchema())
})

test("each component's props read in the order the library declares them", () => {
  for (const name of COMPONENT_NAMES) {
    expect(isComponent(name)).toBe(true)
    expect(propOrder(name)).toEqual(Object.keys(library.components[name]?.props.shape ?? {}))
  }
  // Actions and anything else are not components.
  expect(isComponent("Copy")).toBe(false)
  expect(isComponent("toString")).toBe(false)
  expect(propOrder("Copy")).toBeUndefined()
})
