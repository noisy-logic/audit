import { describe, expect, test } from "bun:test"
import { parseMailto } from "../../src/web/format.ts"

describe("mailto links", () => {
  test("take every address, the copies, the subject and the body", () => {
    expect(
      parseMailto(
        "mailto:ana@example.org,bruno%40example.org?cc=caio@example.org&BCC=dora@example.org&to=eva@example.org&subject=Plans%20for%20C%2B%2B&body=Line%201%0D%0ALine%202",
      ),
    ).toEqual({
      to: [
        { address: "ana@example.org" },
        { address: "bruno@example.org" },
        { address: "eva@example.org" },
      ],
      cc: [{ address: "caio@example.org" }],
      bcc: [{ address: "dora@example.org" }],
      subject: "Plans for C++",
      text: "Line 1\nLine 2",
    })
  })

  test("keep a malformed escape as written instead of failing", () => {
    expect(parseMailto("mailto:%zz?subject=100%")).toEqual({
      to: [],
      cc: [],
      bcc: [],
      subject: "100%",
      text: "",
    })
    expect(parseMailto("mailto:?subject=Hi").subject).toBe("Hi")
  })
})
