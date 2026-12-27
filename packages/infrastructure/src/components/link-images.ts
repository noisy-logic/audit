/**
 * The image proxy behind link cards: avatars an outside service names are fetched by the server,
 * so a browser never contacts that host (which would tell it who looks at the card). Only
 * `https:` addresses that resolve to public addresses, pinned to the address checked, without
 * following redirects, within 5 seconds and 1 MB, and only raster images whose bytes match their
 * declared type: never SVG, which can carry script.
 */
import { LinkImages } from "@audit/application/components/links"
import { Effect, Layer } from "effect"
import { fileTypeFromBuffer } from "file-type"
import { hostAddresses, isPublicAddress, type Resolve, resolveHost } from "../address.ts"
import { type FetchFn, pinnedFetch } from "../pinned-fetch.ts"

export const LINK_IMAGE_MAX_BYTES = 1024 * 1024
const LINK_IMAGE_MS = 5_000
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"])

/** Reads at most `max` bytes; `null` when the body is longer. */
const readCapped = async (response: Response, max: number) => {
  const reader = response.body?.getReader()
  if (reader === undefined) return null
  const chunks: Array<Uint8Array> = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

export const fetchLinkImage = async (
  address: string,
  resolve: Resolve,
  base: FetchFn,
): Promise<{ readonly type: string; readonly bytes: Uint8Array } | null> => {
  const url = new URL(address)
  if (url.protocol !== "https:") return null
  const addresses = await hostAddresses(url.hostname, resolve)
  const pinned = addresses.find(isPublicAddress)
  if (pinned === undefined || !addresses.every(isPublicAddress)) return null
  const response = await pinnedFetch(pinned, base)(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(LINK_IMAGE_MS),
    headers: { accept: [...IMAGE_TYPES].join(", ") },
  })
  const declared = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
  if (response.status !== 200 || declared === undefined || !IMAGE_TYPES.has(declared)) {
    await response.body?.cancel()
    return null
  }
  if (Number(response.headers.get("content-length") ?? 0) > LINK_IMAGE_MAX_BYTES) {
    await response.body?.cancel()
    return null
  }
  const bytes = await readCapped(response, LINK_IMAGE_MAX_BYTES)
  if (bytes === null) return null
  const sniffed = await fileTypeFromBuffer(bytes)
  return sniffed !== undefined && sniffed.mime === declared ? { type: declared, bytes } : null
}

export const linkImagesLayer = (resolve: Resolve = resolveHost, base: FetchFn = fetch) =>
  Layer.succeed(LinkImages, {
    fetch: (url) => Effect.promise(() => fetchLinkImage(url, resolve, base).catch(() => null)),
  })
