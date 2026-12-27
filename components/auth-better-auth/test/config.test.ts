/** Settings the component refuses before anything is asked. */
import { expect, test } from "bun:test"
import { readConfig } from "../src/provider.ts"

test("an address with a user or password in it is refused", () => {
  const base = { baseUrl: "https://auth.example.com" }
  expect(readConfig({ baseUrl: "https://user:pw@auth.example.com" })).toMatchObject({
    field: "baseUrl",
  })
  for (const field of ["signInPage", "resetUrl"]) {
    expect(readConfig({ ...base, [field]: "https://a:b@auth.example.com/page" })).toMatchObject({
      field,
    })
  }
  expect(readConfig(base)).not.toHaveProperty("field")
})
