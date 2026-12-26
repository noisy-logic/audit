/**
 * Timings and the seams tests need. Production uses the defaults; tests send GitHub's requests to
 * a fake server and shorten the timings.
 */

/** One request to a GitHub host, by its real address; redirects are the caller's. */
export type Transport = (host: string, url: string, init: RequestInit) => Promise<Response>

export interface GitHubTimings {
  /** How long one person's answer about one repository is reused. */
  readonly visibilityMs: number
  /** How long a card is reused while events arrive (webhooks or the delivery log). */
  readonly cardWithEventsMs: number
  /** How long a card is reused while nothing tells us of changes (polling). */
  readonly cardWithoutEventsMs: number
  /** Lifetime of a browser flow's state. */
  readonly stateMs: number
  /** A token is renewed this long before it expires. */
  readonly tokenSkewMs: number
  /** Longest one request to GitHub may take. */
  readonly requestMs: number
  /** Without a verified webhook for this long, events are taken from the delivery log. */
  readonly webhookQuietMs: number
  /** Handled deliveries are kept this long for deduplication (GitHub redelivers up to 3 days). */
  readonly deliveryKeepMs: number
  /** A public repository's metadata is asked for again after this long, events or not. */
  readonly publicRecheckMs: number
}

export const DEFAULT_TIMINGS: GitHubTimings = {
  visibilityMs: 10 * 60_000,
  cardWithEventsMs: 24 * 60 * 60_000,
  cardWithoutEventsMs: 60_000,
  stateMs: 10 * 60_000,
  tokenSkewMs: 5 * 60_000,
  requestMs: 10_000,
  webhookQuietMs: 24 * 60 * 60_000,
  deliveryKeepMs: 4 * 24 * 60 * 60_000,
  publicRecheckMs: 60 * 60_000,
}

export interface GitHubOptions {
  /** Where requests go; by default the real hosts, Enterprise ones checked as public first. */
  readonly transport?: Transport
  readonly timings?: Partial<GitHubTimings>
  /**
   * Enterprise hosts on the server's own network, which skip the public-address check. The
   * package's entry reads them from `GITHUB_PRIVATE_HOSTS`, set by the operator.
   */
  readonly privateHosts?: ReadonlyArray<string>
}
