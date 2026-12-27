import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import type { ComponentNet } from "@audit/component-sdk/server"
import { isPublicAddress } from "@audit/infrastructure/address"
import { fetchImage, type ProxyOptions } from "../src/media/proxy.ts"
import { CERT, eventually, IMAGES_ADDRESS, KEY, MAIL_ADDRESS, raw } from "./support/servers.ts"
import { ACCOUNT_BODY, type Harness, startHarness } from "./support/setup.ts"

setDefaultTimeout(30_000)

let harness: Harness | null = null

afterEach(async () => {
  await harness?.close()
  harness = null
})

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d49444154789c6300010000050001" +
    "0d0a2db40000000049454e44ae426082",
  "hex",
)

const create = async (h: Harness, body: Record<string, unknown>) => {
  const answer = await h.host.call(h.alice, "POST", "/accounts", {
    body: { ...ACCOUNT_BODY, ...body },
  })
  return { status: answer.status, body: (await answer.json()) as { error?: { code: string } } }
}

describe("account hosts", () => {
  test("are refused when they resolve to a private address, alone or mixed with public ones", async () => {
    harness = await startHarness()
    const h = harness
    h.host.dns.set("private.mail.test", ["10.0.0.5"])
    h.host.dns.set("mixed.mail.test", [MAIL_ADDRESS, "127.0.0.1"])
    h.host.dns.set("v6.mail.test", ["2001:db8::1", "fd00::1"])
    h.host.dns.set("mapped.mail.test", ["::ffff:192.168.1.1"])
    for (const name of [
      "private.mail.test",
      "mixed.mail.test",
      "v6.mail.test",
      "mapped.mail.test",
    ]) {
      const imap = await create(h, { imap: { host: name, port: 993 } })
      expect({ name, status: imap.status, code: imap.body.error?.code }).toEqual({
        name,
        status: 422,
        code: "imap_host_not_allowed",
      })
      const smtp = await create(h, { smtp: { host: name, port: 465 } })
      expect({ name, status: smtp.status, code: smtp.body.error?.code }).toEqual({
        name,
        status: 422,
        code: "smtp_host_not_allowed",
      })
    }
    expect(await h.host.sql`select * from component_mail.accounts`).toHaveLength(0)
  })

  test("must be names on the allowed ports", async () => {
    harness = await startHarness()
    const h = harness
    for (const body of [
      { imap: { host: "127.0.0.1", port: 993 } },
      { imap: { host: "[::1]", port: 993 } },
      { imap: { host: "localhost", port: 993 } },
      { imap: { host: "imap.mail.test", port: 110 } },
      { imap: { host: "imap.mail.test", port: 465 } },
      { smtp: { host: "smtp.mail.test", port: 25 } },
      { smtp: { host: "smtp.mail.test", port: 993 } },
    ]) {
      const answer = await create(h, body)
      expect({ body, status: answer.status, code: answer.body.error?.code }).toEqual({
        body,
        status: 400,
        code: "invalid",
      })
    }
  })

  test("connect to the resolved address, with the name for SNI and the certificate", async () => {
    const dialled: Array<string> = []
    harness = await startHarness({
      mail: {
        dial: (address, port) => (
          dialled.push(`${address}:${port}`),
          harness!.servers.dial(address, port)
        ),
      },
    })
    const h = harness
    h.host.dns.set("other.example.test", [MAIL_ADDRESS])
    const mismatch = await create(h, { imap: { host: "other.example.test", port: 993 } })
    expect(mismatch.body.error?.code).toBe("imap_tls_failed")
    const created = await create(h, {})
    expect(created.status).toBe(201)
    expect(new Set(dialled)).toEqual(new Set([`${MAIL_ADDRESS}:993`, `${MAIL_ADDRESS}:465`]))
    expect(h.host.resolved).toContain("imap.mail.test")
    expect(h.host.resolved).toContain("smtp.mail.test")
  })

  test("refuse a server that does not offer STARTTLS on 143", async () => {
    harness = await startHarness({ imap: { tls: "none" } })
    const answer = await create(harness, { imap: { host: "imap.mail.test", port: 143 } })
    expect(answer.body.error?.code).toBe("imap_tls_failed")
  })

  test("accept STARTTLS on 143", async () => {
    harness = await startHarness({ imap: { tls: "starttls" } })
    const answer = await create(harness, { imap: { host: "imap.mail.test", port: 143 } })
    expect(answer.status).toBe(201)
  })
})

const requests: Array<{ path: string; headers: Record<string, string> }> = []

/** The remote image server, recording what each request carried. */
const imageServer = async (request: Request): Promise<Response> => {
  const url = new URL(request.url)
  requests.push({ path: url.pathname, headers: Object.fromEntries(request.headers) })
  switch (url.pathname) {
    case "/pixel.png":
      return new Response(PNG, { headers: { "content-type": "image/png" } })
    case "/fake.png":
      return new Response("<script>alert(1)</script>", {
        headers: { "content-type": "image/png" },
      })
    case "/page.html":
      return new Response("<html></html>", { headers: { "content-type": "text/html" } })
    case "/drawing.svg":
      return new Response("<svg xmlns='http://www.w3.org/2000/svg'/>", {
        headers: { "content-type": "image/svg+xml" },
      })
    case "/huge.png":
      return new Response(Buffer.concat([PNG, Buffer.alloc(64 * 1024)]), {
        headers: { "content-type": "image/png" },
      })
    case "/bomb.png":
      return new Response(Bun.gzipSync(Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)])), {
        headers: { "content-type": "image/png", "content-encoding": "gzip" },
      })
    case "/huge-stream.png":
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(PNG)
            controller.enqueue(new Uint8Array(64 * 1024))
            controller.close()
          },
        }),
        { headers: { "content-type": "image/png" } },
      )
    case "/slow.png":
      await Bun.sleep(2000)
      return new Response(PNG, { headers: { "content-type": "image/png" } })
    case "/to-private":
      return Response.redirect("https://internal.mail.test/pixel.png", 302)
    case "/to-public":
      return Response.redirect("/pixel.png", 302)
    default:
      return new Response("missing", { status: 404 })
  }
}

describe("image proxy", () => {
  let https: ReturnType<typeof Bun.serve>
  let http: ReturnType<typeof Bun.serve>

  beforeAll(() => {
    https = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      tls: { key: KEY, cert: CERT },
      fetch: imageServer,
    })
    http = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: imageServer })
  })

  afterAll(() => {
    https.stop(true)
    http.stop(true)
  })

  const dns = new Map<string, ReadonlyArray<string>>([
    ["images.mail.test", [IMAGES_ADDRESS]],
    ["internal.mail.test", ["192.168.0.10"]],
    ["mixed.mail.test", [IMAGES_ADDRESS, "10.1.2.3"]],
    ["wrongcert.example.test", [IMAGES_ADDRESS]],
  ])
  const net: Pick<ComponentNet, "resolvePublic"> = {
    resolvePublic: async (name) => {
      const addresses = dns.get(name) ?? (isPublicAddress(name) ? [name] : undefined)
      if (addresses === undefined || !addresses.every(isPublicAddress))
        throw new Error("not public")
      return addresses
    },
  }
  const options = (): ProxyOptions => ({
    net,
    maxBytes: 32 * 1024,
    timeoutMs: 500,
    ca: [CERT],
    dial: (address, port) =>
      address === IMAGES_ADDRESS
        ? { host: "127.0.0.1", port: port === 443 ? https.port! : http.port! }
        : { host: address, port },
  })

  test("serves a raster image from a public host over https and http, without cookies or referrer", async () => {
    const image = await fetchImage(options(), "https://images.mail.test/pixel.png")
    expect(image.type).toBe("image/png")
    expect(Buffer.from(image.bytes).equals(PNG)).toBe(true)
    expect((await fetchImage(options(), "http://images.mail.test/pixel.png")).type).toBe(
      "image/png",
    )
    const seen = requests.filter((request) => request.path === "/pixel.png")
    for (const request of seen) {
      expect(request.headers["cookie"]).toBeUndefined()
      expect(request.headers["referer"]).toBeUndefined()
      expect(request.headers["host"]).toBe("images.mail.test")
    }
  })

  test("follows a redirect to a public host", async () => {
    expect((await fetchImage(options(), "https://images.mail.test/to-public")).type).toBe(
      "image/png",
    )
  })

  for (const [name, url, reason] of [
    ["a private host", "https://internal.mail.test/pixel.png", "Not a public host"],
    [
      "a host with public and private addresses",
      "https://mixed.mail.test/pixel.png",
      "Not a public host",
    ],
    ["an IP literal of a private network", "http://127.0.0.1/pixel.png", "Not a public host"],
    ["an IPv6 loopback literal", "http://[::1]/pixel.png", "Not a public host"],
    ["a redirect to a private host", "https://images.mail.test/to-private", "Not a public host"],
    [
      "a certificate for another name",
      "https://wrongcert.example.test/pixel.png",
      "could not be fetched",
    ],
    ["a non-standard port", "https://images.mail.test:8443/pixel.png", "Only standard ports"],
    ["credentials in the URL", "https://user:pass@images.mail.test/pixel.png", "No credentials"],
    ["another scheme", "ftp://images.mail.test/pixel.png", "Only http and https"],
    ["an HTML page", "https://images.mail.test/page.html", "Not a raster image"],
    ["an SVG image", "https://images.mail.test/drawing.svg", "Not a raster image"],
    [
      "bytes that are not the declared image",
      "https://images.mail.test/fake.png",
      "not a raster image",
    ],
    ["an image declared over the size limit", "https://images.mail.test/huge.png", "accepted size"],
    [
      "a compressed image that expands over the limit",
      "https://images.mail.test/bomb.png",
      "too large",
    ],
    [
      "an image streamed over the size limit",
      "https://images.mail.test/huge-stream.png",
      "too large",
    ],
    [
      "an image slower than the time limit",
      "https://images.mail.test/slow.png",
      "could not be fetched",
    ],
  ] as const) {
    test(`refuses ${name}`, async () => {
      await expect(fetchImage(options(), url)).rejects.toThrow(reason)
    })
  }

  test("is reachable only through a signed URL for the person's own message", async () => {
    harness = await startHarness({
      imap: {
        inbox: [
          {
            raw: raw({
              id: "img@example.org",
              subject: "Pictures",
              html: `<p>Look</p><img src="https://images.mail.test/pixel.png">`,
            }),
          },
        ],
      },
      mail: {
        dial: (address, port) =>
          address === IMAGES_ADDRESS
            ? { host: "127.0.0.1", port: port === 443 ? https.port! : http.port! }
            : harness!.servers.dial(address, port),
      },
    })
    const h = harness
    h.host.dns.set("images.mail.test", [IMAGES_ADDRESS])
    const accountId = await h.connectAccount()
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.messages`).length === 1,
    )
    const [{ id }] = (await h.host.sql`select id from component_mail.messages`) as [{ id: string }]
    const withheld = await h.json<{
      message: { document: string; remoteImages: number; blockedImages: number }
    }>(h.host.call(h.alice, "GET", `/messages/${id}`))
    expect(withheld.message.remoteImages).toBe(1)
    expect(withheld.message.blockedImages).toBe(1)
    expect(withheld.message.document).not.toContain("images.mail.test")
    const shown = await h.json<{ message: { document: string } }>(
      h.host.call(h.alice, "GET", `/messages/${id}?images=allow`),
    )
    const src = /src="https:\/\/app\.example\.test\/hooks\/mail(\/img\?t=[^"]+)"/.exec(
      shown.message.document,
    )?.[1]
    expect(src).toBeDefined()
    const image = await h.host.callHook("GET", src!)
    expect(image.status).toBe(200)
    expect(image.headers.get("content-type")).toBe("image/png")
    expect(image.headers.get("x-content-type-options")).toBe("nosniff")
    expect(image.headers.get("cross-origin-resource-policy")).toBe("cross-origin")
    expect(Buffer.from(await image.arrayBuffer()).equals(PNG)).toBe(true)

    const tampered = src!.replace(/\.[^.]+$/, ".AAAA")
    expect((await h.host.callHook("GET", tampered)).status).toBe(404)
    // Removing the account voids the URLs made for its messages.
    await h.json(h.host.call(h.alice, "DELETE", `/accounts/${accountId}`))
    expect((await h.host.callHook("GET", src!)).status).toBe(404)
  })
})
