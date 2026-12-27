import { describe, expect, test } from "bun:test"
import { errorKind, validationField } from "./errors.ts"

describe("errorKind", () => {
  test.each([
    ["Unauthorized", "unauthorized"],
    ["Forbidden", "forbidden"],
    ["NotFound", "notFound"],
    ["Conflict", "conflict"],
    ["ValidationError", "validation"],
    ["RateLimited", "rateLimited"],
    ["SomethingElse", "unknown"],
  ])("maps %s to %s", (tag, kind) => {
    expect(errorKind({ _tag: tag })).toBe(kind as ReturnType<typeof errorKind>)
  })

  test("a transport failure is a network error, an HTTP failure a server error", () => {
    const wrap = (reason: string) => ({
      _tag: "HttpClientError",
      detail: { _tag: "HttpClientError", reason: { _tag: reason } },
    })
    expect(errorKind(wrap("TransportError"))).toBe("network")
    expect(errorKind(wrap("StatusCodeError"))).toBe("server")
    expect(errorKind(wrap("DecodeError"))).toBe("server")
    expect(errorKind({ _tag: "HttpClientError", reason: { _tag: "TransportError" } })).toBe(
      "network",
    )
  })

  test("non-tagged values are unknown", () => {
    expect(errorKind(new Error("boom"))).toBe("unknown")
    expect(errorKind(null)).toBe("unknown")
  })
})

describe("validationField", () => {
  test("reads the field from a wrapped ApiError detail", () => {
    expect(validationField({ _tag: "ValidationError", detail: { field: "email" } })).toBe("email")
  })

  test("returns undefined when there is no field", () => {
    expect(validationField({ _tag: "ValidationError", message: "bad" })).toBeUndefined()
  })
})
