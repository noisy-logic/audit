/**
 * Cards for the outside addresses rich text holds: what installed link providers let the reader
 * see of each (`POST /api/links/preview`), whatever the answer, since a component that draws its
 * own cards shows the hidden and connect answers too. An address no provider recognises gets no
 * card and stays a plain link; a failed request shows none rather than an error.
 */
import { addressesIn, LINK_LIMITS, type LinkPreview } from "@audit/domain/components/links"
import { callApi } from "../api.ts"
import { linkTarget } from "../links.ts"
import { queryOptions } from "../query.ts"

/** The web addresses of `doc` that leave the app, in order, at most one request's worth. */
export const externalAddresses = (doc: unknown): ReadonlyArray<string> =>
  addressesIn(doc)
    .filter((address) => linkTarget(address)?.kind === "external" && /^https?:/i.test(address))
    .slice(0, LINK_LIMITS.addressesPerPreview)

const NONE: ReadonlyArray<LinkPreview> = []

/** The previews of the recognised addresses among `addresses`. */
export const linkCardsQuery = (addresses: ReadonlyArray<string>) =>
  queryOptions({
    queryKey: ["links", "preview", ...addresses] as const,
    queryFn: () =>
      callApi((api) => api.links.preview({ payload: { addresses } })).catch(() => NONE),
    staleTime: 5 * 60_000,
  })
