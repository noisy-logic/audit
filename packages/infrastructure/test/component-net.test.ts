/**
 * `host.net.resolvePublic` tells a lookup that failed (worth retrying) from an address the server
 * must not reach (not worth retrying), so a resolver outage does not look like a private host.
 */
import { policedFetchWith, resolvePublicWith } from "@audit/infrastructure/components/runtime"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: { code?: string }) => error.code,
  )

test("a failed or empty lookup is unresolved", async () => {
  const outage = resolvePublicWith(() => Promise.reject(new Error("SERVFAIL")))
  expect(await codeOf(outage("mail.example.com"))).toBe("unresolved")
  const empty = resolvePublicWith(() => Promise.resolve([]))
  expect(await codeOf(empty("mail.example.com"))).toBe("unresolved")
})

test("a private address or a local name is not public", async () => {
  const mixed = resolvePublicWith(() => Promise.resolve(["93.184.216.34", "10.0.0.5"]))
  expect(await codeOf(mixed("mail.example.com"))).toBe("not_public")
  const none = resolvePublicWith(() => Promise.reject(new Error("not asked")))
  expect(await codeOf(none("localhost"))).toBe("not_public")
  expect(await codeOf(none("127.0.0.1"))).toBe("not_public")
})

test("public addresses are returned", async () => {
  const lookup = resolvePublicWith(() => Promise.resolve(["93.184.216.34"]))
  expect(await lookup("mail.example.com")).toEqual(["93.184.216.34"])
})

/** What `host.net.fetch` connects to, without a network: the base records the URL it got. */
const policed = (
  addresses: Record<string, ReadonlyArray<string>>,
  listed: ReadonlyArray<string>,
) => {
  const connected: Array<{ url: string; redirect: string | undefined }> = []
  const fetchVia = policedFetchWith(
    async (host) => addresses[host] ?? [],
    listed,
    async (url, init) => {
      connected.push({ url: String(url), redirect: init?.redirect })
      return new Response("ok")
    },
  )
  return { connected, fetchVia }
}

test("a fetch goes over https to the public address it checked, redirects unfollowed", async () => {
  const { connected, fetchVia } = policed({ "api.example.com": ["93.184.216.34"] }, [])
  expect(await (await fetchVia("https://api.example.com/v1")).text()).toBe("ok")
  expect(connected).toEqual([{ url: "https://93.184.216.34/v1", redirect: "manual" }])
  expect(await codeOf(fetchVia("http://api.example.com/v1"))).toBe("refused")
  expect(await codeOf(fetchVia("https://user:pw@api.example.com/"))).toBe("refused")
})

test("a private host is reached only when listed, over http too, and link-local never", async () => {
  const { connected, fetchVia } = policed(
    { "models.lan": ["10.0.0.7"], "metadata.lan": ["169.254.169.254"] },
    ["models.lan", "metadata.lan"],
  )
  expect(await (await fetchVia("http://models.lan:11434/api")).text()).toBe("ok")
  expect(connected.map((call) => call.url)).toEqual(["http://10.0.0.7:11434/api"])
  expect(await codeOf(fetchVia("http://metadata.lan/"))).toBe("not_public")
  const unlisted = policed({ "models.lan": ["10.0.0.7"] }, []).fetchVia
  expect(await codeOf(unlisted("https://models.lan/"))).toBe("not_public")
  expect(await codeOf(unlisted("http://models.lan/"))).toBe("refused")
})

test("only the standard request fields go on, and no proxy from the environment", async () => {
  const sent: Array<Record<string, unknown>> = []
  const fetchVia = policedFetchWith(
    async () => ["93.184.216.34"],
    [],
    async (_url, init) => {
      sent.push({ ...init })
      return new Response("ok")
    },
  )
  await fetchVia("https://api.example.com/", {
    method: "POST",
    body: "x",
    unix: "/var/run/docker.sock",
    proxy: "http://127.0.0.1:3128",
    tls: { rejectUnauthorized: false },
  } as never)
  expect(sent[0]).toMatchObject({ method: "POST", body: "x", redirect: "manual", proxy: false })
  expect(sent[0]).not.toHaveProperty("unix")
  expect(sent[0]?.tls).toEqual({ serverName: "api.example.com" })
})

describe("limits", () => {
  let server: Bun.Server<undefined>
  const zeros = new Uint8Array(8 * 1024 * 1024)
  beforeAll(() => {
    const packed = Bun.gzipSync(zeros)
    server = Bun.serve({
      port: 0,
      fetch: (request) => {
        const path = new URL(request.url).pathname
        if (path === "/bomb")
          return new Response(packed, { headers: { "content-encoding": "gzip" } })
        if (path === "/small") return new Response("fine")
        // Headers at once, then a body that never ends.
        return new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(1)) }))
      },
    })
  })
  afterAll(() => server.stop(true))

  const local = (lookup: () => Promise<ReadonlyArray<string>> = async () => ["127.0.0.1"]) =>
    policedFetchWith(lookup, ["local.test"])
  const read = (response: Promise<Response>) =>
    response
      .then((r) => r.arrayBuffer())
      .then(
        (body) => body.byteLength,
        (error: { code?: string }) => error.code,
      )

  test("the size limit counts the decompressed answer", async () => {
    const url = `http://local.test:${server.port}/bomb`
    expect(await read(local()(url, { maxBytes: 1024 * 1024 }))).toBe("too_large")
    expect(await read(local()(url, { maxBytes: 16 * 1024 * 1024 }))).toBe(zeros.byteLength)
    expect(await read(local()(`http://local.test:${server.port}/small`))).toBe(4)
  })

  test("the time limit covers the lookup, the headers and the body", async () => {
    const slowBody = `http://local.test:${server.port}/slow`
    expect(await read(local()(slowBody, { timeoutMs: 300 }))).toBe("timeout")
    const hung = local(() => new Promise(() => {}))
    expect(await read(hung(slowBody, { timeoutMs: 300 }))).toBe("timeout")
    expect(await read(local()(slowBody, { timeoutMs: 10 * 60_000 }))).toBe("refused")
  })
})
