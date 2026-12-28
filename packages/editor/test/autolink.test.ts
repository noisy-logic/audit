import { expect, test } from "bun:test"
import { bareLinks } from "../src/autolink.ts"

const found = (text: string) =>
  bareLinks(text).map((link) => [text.slice(link.from, link.to), link.href])

test("an address ends before the punctuation that ends a sentence", () => {
  expect(found("See https://example.com/a. Then www.example.org, then stop!")).toEqual([
    ["https://example.com/a", "https://example.com/a"],
    ["www.example.org", "http://www.example.org"],
  ])
})

test("a closing parenthesis stays only when the address opened one", () => {
  expect(found("(see https://en.wikipedia.org/wiki/Foo_(bar))")).toEqual([
    ["https://en.wikipedia.org/wiki/Foo_(bar)", "https://en.wikipedia.org/wiki/Foo_(bar)"],
  ])
  expect(found("(https://example.com/x)")).toEqual([
    ["https://example.com/x", "https://example.com/x"],
  ])
})

test("an entity at the end and a < end the address", () => {
  expect(found("https://example.com/q?a=1&amp; and https://example.com/b<c")).toEqual([
    ["https://example.com/q?a=1", "https://example.com/q?a=1"],
    ["https://example.com/b", "https://example.com/b"],
  ])
})

test("no address inside a word, without a period in the domain or with _ near its end", () => {
  expect(
    found("xhttps://example.com http://localhost:3000 www.exa_mple.com https://a_b.example.com"),
  ).toEqual([["https://a_b.example.com", "https://a_b.example.com"]])
})

test("a port and a path after the domain are kept, in any case of the scheme", () => {
  expect(found("HTTPS://Example.com:8080/a/b?c=d#e")).toEqual([
    ["HTTPS://Example.com:8080/a/b?c=d#e", "HTTPS://Example.com:8080/a/b?c=d#e"],
  ])
})
