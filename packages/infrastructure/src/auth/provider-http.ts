/**
 * `ProviderHttp` over `fetch`: resolve, check every address, pin the first, no redirects, limits.
 */
import {
  ProviderHttp,
  type ProviderHttpResponse,
  ProviderUnreachable,
  type UnreachableReason,
} from "@audit/application/auth/provider-http"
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

/** A refusal of this client, as opposed to the network failing underneath it. */
class Refused extends Error {
  constructor(readonly reason: UnreachableReason) {
    super(reason)
  }
}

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
          const target = URL.parse(url)
          if (target === null || (target.protocol !== "https:" && target.protocol !== "http:")) {
            throw new Refused("invalid_url")
          }
          // A name server that never answers is down like the provider.
          const addresses = await Promise.race([
            hostAddresses(normalizeHost(target.hostname), resolve).catch((): never => {
              throw new Refused("unresolved")
            }),
            Bun.sleep(timeoutMs).then((): never => {
              throw new Refused("unresolved")
            }),
          ])
          if (addresses.length === 0) throw new Refused("unresolved")
          for (const address of addresses) {
            if (isLinkLocalAddress(address)) throw new Refused("link_local")
            if (
              (!options.allowPrivate || request.publicOnly === true) &&
              !isPublicAddress(address)
            ) {
              throw new Refused("private")
            }
            // Plain HTTP only to a private address the server allowed: on the open network anyone
            // on the path could read the passwords or answer as the provider.
            if (target.protocol === "http:" && isPublicAddress(address)) {
              throw new Refused("plain_http")
            }
          }
          const pinned = addresses[0] ?? ""
          const response = await pinnedFetch(pinned, options.base)(target, {
            method: request.method ?? "GET",
            headers: request.headers ?? {},
            ...(request.body === undefined ? {} : { body: request.body }),
            redirect: "manual",
            signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
          })
          if (response.status >= 300 && response.status < 400) {
            await response.body?.cancel()
            throw new Refused("redirect")
          }
          const body = await readLimited(response, maxBytes)
          if (body === null) throw new Refused("too_large")
          return {
            status: response.status,
            headers: response.headers,
            body,
            private: !isPublicAddress(pinned),
          }
        },
        catch: (error) =>
          new ProviderUnreachable({
            reason:
              error instanceof Refused
                ? error.reason
                : error instanceof DOMException &&
                    (error.name === "TimeoutError" || error.name === "AbortError")
                  ? "timeout"
                  : "network",
          }),
      }),
  })
}

export const providerHttpLayer = (options: ProviderHttpOptions) =>
  Layer.succeed(ProviderHttp, makeProviderHttp(options))
