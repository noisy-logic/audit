/** Settings the component refuses before anything is asked. */
import { expect, test } from "bun:test"
import { readConfig } from "../src/provider.ts"

test("an issuer with a user or password in it is refused", () => {
  for (const issuer of [
    "https://user:pw@id.example.com/realms/acme",
    "https://user@id.example.com",
  ]) {
    expect(readConfig({ issuer, clientId: "audit" })).toMatchObject({ field: "issuer" })
  }
  expect(
    readConfig({ issuer: "https://id.example.com/realms/acme", clientId: "audit" }),
  ).not.toHaveProperty("field")
})
