/** Which `Authentication-Results` header counts, and what it must say. */
import { describe, expect, test } from "bun:test"
import { senderVerified, trustedSites } from "../src/mail/authentication.ts"

const SITES = trustedSites("alice@example.org", "imap.example.org")
const RECEIVED = "Received: from mx.sender.com by mx.example.org; Mon, 1 Jan 2024 00:00:00 +0000"
const ours = (results: string) => `Authentication-Results: mx.example.org; ${results}`

const verified = (lines: ReadonlyArray<string>, from = "ann@sender.com", sites = SITES) =>
  senderVerified(lines.join("\r\n"), from, sites)

describe("the sender is verified", () => {
  test("by the server's own header above Received saying DMARC passed for the From domain", () => {
    expect(verified([ours("spf=pass; dmarc=pass header.from=sender.com"), RECEIVED])).toBe(true)
  })

  test("or DKIM passed for the From domain or a domain it is under", () => {
    expect(verified([ours("dkim=pass header.d=sender.com"), RECEIVED])).toBe(true)
    expect(verified([ours("dkim=pass header.d=sender.com"), RECEIVED], "ann@news.sender.com")).toBe(
      true,
    )
    expect(verified([ours("dkim=pass (good) header.i=@sender.com"), RECEIVED])).toBe(true)
  })

  test("for gmail accounts by Google's servers", () => {
    const gmail = trustedSites("alice@gmail.com", "imap.gmail.com")
    expect(
      verified(
        ["Authentication-Results: mx.google.com; dmarc=pass header.from=sender.com", RECEIVED],
        "ann@sender.com",
        gmail,
      ),
    ).toBe(true)
  })
})

describe("the sender is not verified", () => {
  test("by a header written into the message, below the server's Received", () => {
    expect(verified([RECEIVED, ours("dmarc=pass header.from=sender.com")])).toBe(false)
  })

  test("by a header above Received that another server's name signs", () => {
    for (const authserv of ["mx.evil.com", "example.org.evil.com", "evilexample.org"]) {
      expect(
        verified([
          `Authentication-Results: ${authserv}; dmarc=pass header.from=sender.com`,
          RECEIVED,
        ]),
      ).toBe(false)
    }
  })

  test("when only a lower one of several headers passes", () => {
    expect(
      verified([
        ours("dkim=fail header.d=sender.com; dmarc=fail header.from=sender.com"),
        ours("dmarc=pass header.from=sender.com"),
        RECEIVED,
      ]),
    ).toBe(false)
  })

  test("for a lookalike domain", () => {
    expect(verified([ours("dkim=pass header.d=sender.co"), RECEIVED])).toBe(false)
    expect(
      verified([ours("dkim=pass header.d=sender.com"), RECEIVED], "ann@sender.com.evil.org"),
    ).toBe(false)
    expect(verified([ours("dkim=pass header.d=com"), RECEIVED])).toBe(false)
    expect(verified([ours("dmarc=pass header.from=sender.co"), RECEIVED])).toBe(false)
    expect(verified([ours("dkim=pass header.d=evilsender.com"), RECEIVED])).toBe(false)
  })

  test("without a usable result", () => {
    expect(verified([ours("spf=pass smtp.mailfrom=sender.com"), RECEIVED])).toBe(false)
    expect(verified([ours("dmarc=none header.from=sender.com"), RECEIVED])).toBe(false)
    expect(verified([ours("dmarc=pass header.from=sender.com")])).toBe(false)
    expect(verified([RECEIVED])).toBe(false)
  })
})
