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

test("an address with a user or password in it is refused", () => {
  for (const baseUrl of [
    "https://user:pw@login.example.com/audit",
    "https://user@login.example.com",
  ]) {
    expect(readConfig({ ...base, baseUrl })).toMatchObject({ field: "baseUrl" })
  }
  expect(readConfig({ ...base, resetUrl: "https://a:b@login.example.com/reset" })).toMatchObject({
    field: "resetUrl",
  })
})
