/** Mapped field names reach into request and answer objects, so none may reach their prototype. */
import { expect, test } from "bun:test"
import { readConfig } from "../src/provider.ts"

const base = { baseUrl: "https://login.example.com/audit", secret: "x".repeat(32) }

test("a field name through __proto__, prototype or constructor is refused", () => {
  for (const line of [
    "password=__proto__.polluted",
    "id=__proto__",
    "email=user.constructor.prototype",
    "status=prototype.x",
  ]) {
    expect({ line, config: readConfig({ ...base, fields: [line] }) }).toMatchObject({
      line,
      config: { field: "fields" },
    })
  }
  expect(readConfig({ ...base, fields: ["id=user.uuid"] })).not.toHaveProperty("field")
})
