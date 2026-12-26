/**
 * Google signs in any Google account and sets `email_verified` also for a company address on a
 * personal account; it vouches only for Gmail and for Workspace accounts (`hd`).
 */
import { expect, test } from "bun:test"
import { addressOf } from "../src/provider.ts"

const GOOGLE = "https://accounts.google.com"
const bob = { email: "bob@acme.com", email_verified: true }

test("a personal Google account with a company address is not that company's", () => {
  expect(addressOf(GOOGLE, bob, undefined)).toEqual({
    email: "bob@acme.com",
    emailVerified: false,
    domain: "",
  })
})

test("a Workspace account counts, and the allow-list checks its hd", () => {
  expect(addressOf(GOOGLE, bob, "acme.com")).toEqual({
    email: "bob@acme.com",
    emailVerified: true,
    domain: "acme.com",
  })
  // An address in another domain of the organization still belongs to the organization in hd.
  expect(addressOf(GOOGLE, { ...bob, email: "bob@acme.example" }, "Acme.com").domain).toBe(
    "acme.com",
  )
  expect(addressOf(GOOGLE, { ...bob, email_verified: false }, "acme.com")).toMatchObject({
    emailVerified: false,
    domain: "",
  })
})

test("a Gmail address counts without hd", () => {
  expect(addressOf(GOOGLE, { email: "bob@gmail.com", email_verified: true }, undefined)).toEqual({
    email: "bob@gmail.com",
    emailVerified: true,
    domain: "gmail.com",
  })
})

test("other issuers are taken at their email_verified", () => {
  expect(addressOf("https://id.example.com/realms/acme", bob, undefined)).toEqual({
    email: "bob@acme.com",
    emailVerified: true,
    domain: "acme.com",
  })
})
