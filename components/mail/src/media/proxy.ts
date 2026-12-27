/**
 * Fetches a remote image for a message the person chose to show images of. Only http and https
 * on their standard ports; every host, including each redirect's, goes through `resolvePublic`
 * and the request goes to the returned address with the original name for TLS. No cookies, no
 * referrer, a time and size limit, and only raster images whose bytes match their type.
 */
import type { ComponentNet } from "@audit/component-sdk/server"
import type { Dial } from "../options.ts"

export interface ProxyOptions {
  readonly net: Pick<ComponentNet, "resolvePublic">
  readonly maxBytes: number
  readonly timeoutMs: number
  readonly ca?: ReadonlyArray<string>
  readonly dial?: Dial
}

export class ProxyRefused extends Error {}

export interface ProxiedImage {
  readonly type: string
  readonly bytes: Uint8Array
}

const MAX_REDIRECTS = 3

/** Magic bytes of the raster formats served. */
const sniff = (bytes: Uint8Array): string | null => {
  const starts = (...values: ReadonlyArray<number>) =>
    values.every((value, index) => bytes[index] === value)
  const ascii = (offset: number, text: string) =>
    [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0))
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png"
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg"
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "image/gif"
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp"
  if (ascii(4, "ftypavif") || ascii(4, "ftypavis")) return "image/avif"
  if (ascii(0, "BM")) return "image/bmp"
  if (starts(0x00, 0x00, 0x01, 0x00)) return "image/x-icon"
  return null
}

const DECLARED = /^image\/(png|jpeg|jpg|pjpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/

const readCapped = async (
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array> => {
  if (body === null) return new Uint8Array()
  const chunks: Array<Uint8Array> = []
  let total = 0
  for await (const chunk of body) {
    total += chunk.byteLength
    if (total > maxBytes) {
      await body.cancel().catch(() => {})
      throw new ProxyRefused("Image is too large")
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export const fetchImage = async (options: ProxyOptions, address: string): Promise<ProxiedImage> => {
  const signal = AbortSignal.timeout(options.timeoutMs)
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw new ProxyRefused("Not a URL")
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw new ProxyRefused("Only http and https")
    if (url.username !== "" || url.password !== "")
      throw new ProxyRefused("No credentials in image URLs")
    if (url.port !== "") throw new ProxyRefused("Only standard ports")
    const hostname = url.hostname.replace(/^\[|\]$/g, "")
    let addresses: ReadonlyArray<string>
    try {
      addresses = await options.net.resolvePublic(hostname)
    } catch {
      throw new ProxyRefused("Not a public host")
    }
    const ip = addresses[0]
    if (ip === undefined) throw new ProxyRefused("Host does not resolve")
    const standard = url.protocol === "https:" ? 443 : 80
    const socket = options.dial?.(ip, standard) ?? { host: ip, port: standard }
    const target = `${url.protocol}//${socket.host.includes(":") ? `[${socket.host}]` : socket.host}:${socket.port}${url.pathname}${url.search}`
    const isName = !/^[\d.]+$/.test(hostname) && !hostname.includes(":")
    let response: Response
    try {
      response = await fetch(target, {
        method: "GET",
        redirect: "manual",
        signal,
        headers: {
          host: url.host,
          accept: "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9",
          "user-agent": "audit-mail-image-proxy",
        },
        ...(url.protocol === "https:"
          ? {
              tls: {
                rejectUnauthorized: true,
                ...(isName ? { serverName: hostname } : {}),
                ...(options.ca === undefined ? {} : { ca: [...options.ca] }),
              },
            }
          : {}),
      } as RequestInit)
    } catch {
      throw new ProxyRefused("The image could not be fetched")
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      await response.body?.cancel().catch(() => {})
      if (location === null) throw new ProxyRefused("Redirect without a location")
      url = new URL(location, url)
      continue
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {})
      throw new ProxyRefused(`The image server answered ${response.status}`)
    }
    const declared = (response.headers.get("content-type") ?? "")
      .split(";")[0]!
      .trim()
      .toLowerCase()
    const length = Number(response.headers.get("content-length") ?? "0")
    if (!DECLARED.test(declared) || length > options.maxBytes) {
      await response.body?.cancel().catch(() => {})
      throw new ProxyRefused("Not a raster image of an accepted size")
    }
    const bytes = await readCapped(response.body, options.maxBytes)
    const type = sniff(bytes)
    if (type === null) throw new ProxyRefused("The bytes are not a raster image")
    return { type, bytes }
  }
  throw new ProxyRefused("Too many redirects")
}
