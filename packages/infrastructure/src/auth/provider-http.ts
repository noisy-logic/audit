/**
 * `ProviderHttp` over `fetch`: resolve, check every address, pin the first, no redirects, limits.
 */
import { ProviderHttp, type ProviderHttpResponse } from "@audit/application/auth/provider-http"
import { AuthUnavailable } from "@audit/domain/errors"
import { Effect, Layer } from "effect"
import {
  hostAddresses,
  isLinkLocalAddress,
  isPublicAddress,
  normalizeHost,
  type Resolve,
  resolveHost,
} from "../address.ts"
import { type FetchFn, pinnedFetch } from "../pinned-fetch.ts"

export interface ProviderHttpOptions {
  /** `AUTH_ALLOW_PRIVATE_URLS`: loopback and private ranges are allowed (never link-local). */
  readonly allowPrivate: boolean
  readonly resolve?: Resolve
  readonly base?: FetchFn
  readonly timeoutMs?: number
  readonly maxBytes?: number
}

const UNREACHABLE = "The sign-in provider could not be reached"

/** Reads at most `maxBytes` of the body; more is a failure, not a truncation. */
const readLimited = async (response: Response, maxBytes: number): Promise<string | null> => {
  const reader = response.body?.getReader()
  if (reader === undefined) return ""
  const chunks: Array<Uint8Array> = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

export const makeProviderHttp = (options: ProviderHttpOptions) => {
  const resolve = options.resolve ?? resolveHost
  const timeoutMs = options.timeoutMs ?? 10_000
  const maxBytes = options.maxBytes ?? 1024 * 1024
  return ProviderHttp.of({
    fetch: (url, request = {}) =>
      Effect.tryPromise({
        try: async (signal): Promise<ProviderHttpResponse> => {
          const target = new URL(url)
          if (target.protocol !== "https:" && target.protocol !== "http:") throw new Error("scheme")
          // A name server that never answers is down like the provider.
          const addresses = await Promise.race([
            hostAddresses(normalizeHost(target.hostname), resolve),
            Bun.sleep(timeoutMs).then((): never => {
              throw new Error("dns timeout")
            }),
          ])
          if (addresses.length === 0) throw new Error("unresolved")
          for (const address of addresses) {
            if (isLinkLocalAddress(address)) throw new Error("link-local")
            if (!options.allowPrivate && !isPublicAddress(address)) throw new Error("private")
            // Plain HTTP only to a private address the server allowed: on the open network anyone
            // on the path could read the passwords or answer as the provider.
            if (target.protocol === "http:" && isPublicAddress(address)) throw new Error("http")
          }
          const response = await pinnedFetch(addresses[0] ?? "", options.base)(target, {
            method: request.method ?? "GET",
            headers: request.headers ?? {},
            ...(request.body === undefined ? {} : { body: request.body }),
            redirect: "manual",
            signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
          })
          if (response.status >= 300 && response.status < 400) {
            await response.body?.cancel()
            throw new Error("redirect")
          }
          const body = await readLimited(response, maxBytes)
          if (body === null) throw new Error("too large")
          return { status: response.status, headers: response.headers, body }
        },
        catch: () => new AuthUnavailable({ message: UNREACHABLE }),
      }),
  })
}

export const providerHttpLayer = (options: ProviderHttpOptions) =>
  Layer.succeed(ProviderHttp, makeProviderHttp(options))
