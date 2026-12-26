/**
 * Links to things outside Audit: an issue, a pull request, a repository. A component declares URL
 * patterns, turns an address into a stable key and tells each viewer what the key is (`visible`
 * with a card, `hidden`, or `connect` when the viewer must first link an account). Only the
 * address the author wrote and the key are ever stored; a card lives in memory, per viewer.
 */
import { Schema } from "effect"

/** The colour a card's status takes. */
export const LINK_TONES = [
  "open",
  "progress",
  "done",
  "closed",
  "draft",
  "danger",
  "neutral",
] as const
export const LinkTone = Schema.Literals(LINK_TONES)
export type LinkTone = typeof LinkTone.Type

/**
 * A stored key: `<component id>:<link id>:<the provider's own key>`, such as
 * `github:issue:R_kgDO:12`. The component part tells the host whose provider resolves it; the rest
 * is the provider's and stays stable across renames.
 */
export const EXTERNAL_KEY_MAX = 400

const KEY_PATTERN = /^([a-z][a-z0-9-]{0,39}):([a-z][a-z0-9_]{0,39}):([\x21-\x7e]{1,300})$/

export interface ExternalKeyParts {
  readonly componentId: string
  readonly linkId: string
  readonly local: string
}

export const parseExternalKey = (key: string): ExternalKeyParts | null => {
  const match = KEY_PATTERN.exec(key)
  return match === null ? null : { componentId: match[1]!, linkId: match[2]!, local: match[3]! }
}

/** A provider's own key: 1 to 300 printable ASCII characters without spaces. */
export const isLocalLinkKey = (local: string): boolean => /^[\x21-\x7e]{1,300}$/.test(local)

export const externalKey = (componentId: string, linkId: string, local: string) =>
  `${componentId}:${linkId}:${local}`

export const ExternalKey = Schema.String.check(
  Schema.makeFilter<string>((key) =>
    parseExternalKey(key) === null
      ? "must be <component id>:<link id>:<key>, at most 400 printable characters"
      : undefined,
  ),
)

export const LinkCard = Schema.Struct({
  /** What sort of thing: `issue`, `pull`, `repo`. */
  kind: Schema.String,
  title: Schema.String,
  subtitle: Schema.optionalKey(Schema.String),
  /** Where it opens: the address itself unless the provider names a better one. */
  url: Schema.String,
  /** A Lucide icon name. */
  icon: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.Struct({ label: Schema.String, tone: LinkTone })),
  /** Avatars go through the server (`/api/links/image`), never straight to the outside host. */
  people: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        avatarUrl: Schema.optionalKey(Schema.String),
        role: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  labels: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, color: Schema.optionalKey(Schema.String) })),
  ),
  fields: Schema.optionalKey(
    Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
  ),
  /** ISO 8601. */
  updatedAt: Schema.optionalKey(Schema.String),
})
export type LinkCard = typeof LinkCard.Type

/** What one viewer may know of one key. */
export const LinkView = Schema.Union([
  Schema.Struct({ state: Schema.Literal("visible"), card: LinkCard }),
  /** Nothing: it may not exist, or the viewer may not see it. The interface shows the address. */
  Schema.Struct({ state: Schema.Literal("hidden") }),
  /** The viewer must connect an account first; `path` is a page of the component. */
  Schema.Struct({ state: Schema.Literal("connect"), label: Schema.String, path: Schema.String }),
])
export type LinkView = typeof LinkView.Type

export const HIDDEN_LINK: LinkView = { state: "hidden" }

/**
 * Per request: keys resolved at once, addresses previewed at once, the picker's results and the
 * length of its query.
 */
export const LINK_LIMITS = {
  keysPerRequest: 100,
  addressesPerPreview: 20,
  addressLength: 2000,
  searchResults: 20,
  queryLength: 200,
} as const

const clip = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.slice(0, max) : undefined

/** The objects among the first `max` entries of a list a provider sent. */
const list = (value: unknown, max: number) =>
  (Array.isArray(value) ? value : [])
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .slice(0, max)

const isWebAddress = (value: string) => {
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:"
  } catch {
    return false
  }
}

/**
 * A card as a provider answered it, cut to sizes the interface can show and with anything it
 * cannot use dropped: addresses that are not web addresses, colours that are not hex, more than a
 * handful of people, labels or fields. `image` turns an avatar address into the server's proxy
 * address. `null` when it has no title or address.
 */
export const normalizeCard = (raw: unknown, image: (url: string) => string): LinkCard | null => {
  if (typeof raw !== "object" || raw === null) return null
  const card = raw as Record<string, unknown>
  const title = clip(card.title, 300)
  const url = clip(card.url, 2000)
  if (title === undefined || url === undefined || !isWebAddress(url)) return null
  const subtitle = clip(card.subtitle, 300)
  const icon = clip(card.icon, 64)
  const updatedAt = clip(card.updatedAt, 40)
  const status = card.status as Record<string, unknown> | undefined
  const statusLabel = clip(status?.label, 60)
  const tone = LINK_TONES.find((known) => known === status?.tone) ?? "neutral"
  const people = list(card.people, 10).flatMap((person) => {
    const name = clip(person.name, 100)
    if (name === undefined) return []
    const avatar = clip(person.avatarUrl, 2000)
    const role = clip(person.role, 60)
    return [
      {
        name,
        ...(avatar !== undefined && avatar.startsWith("https:") && isWebAddress(avatar)
          ? { avatarUrl: image(avatar) }
          : {}),
        ...(role === undefined ? {} : { role }),
      },
    ]
  })
  const labels = list(card.labels, 20).flatMap((label) => {
    const name = clip(label.name, 60)
    const color = clip(label.color, 7)
    if (name === undefined) return []
    return [{ name, ...(color !== undefined && /^#?[0-9a-fA-F]{6}$/.test(color) ? { color } : {}) }]
  })
  const fields = list(card.fields, 10).flatMap((field) => {
    const label = clip(field.label, 60)
    const value = clip(field.value, 300)
    return label === undefined || value === undefined ? [] : [{ label, value }]
  })
  return {
    kind: clip(card.kind, 40) ?? "link",
    title,
    url,
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(icon === undefined ? {} : { icon }),
    ...(statusLabel === undefined ? {} : { status: { label: statusLabel, tone } }),
    ...(people.length === 0 ? {} : { people }),
    ...(labels.length === 0 ? {} : { labels }),
    ...(fields.length === 0 ? {} : { fields }),
    ...(updatedAt === undefined || Number.isNaN(Date.parse(updatedAt)) ? {} : { updatedAt }),
  }
}

/**
 * Web addresses in rich text (ProseMirror JSON): the `href` of every link mark and every
 * `http(s)://` run in plain text, in order of appearance, each once. These are what the author
 * wrote; nothing else of the text is kept.
 */
export const addressesIn = (json: unknown): ReadonlyArray<string> => {
  const found = new Set<string>()
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child)
      return
    }
    if (typeof node !== "object" || node === null) return
    const value = node as {
      readonly type?: unknown
      readonly text?: unknown
      readonly marks?: unknown
      readonly content?: unknown
    }
    if (Array.isArray(value.marks)) {
      for (const mark of value.marks as ReadonlyArray<{ type?: unknown; attrs?: unknown }>) {
        const href = (mark.attrs as { href?: unknown } | undefined)?.href
        if (mark.type === "link" && typeof href === "string" && href.length <= 2000) found.add(href)
      }
    }
    if (typeof value.text === "string") {
      for (const match of value.text.matchAll(/https?:\/\/[^\s<>"'`]+/g)) {
        // Punctuation that ends a sentence is not part of the address.
        const address = match[0].replace(/[.,;:!?)\]}]+$/, "")
        if (address.length <= 2000) found.add(address)
      }
    }
    visit(value.content)
  }
  visit(json)
  return [...found]
}

/** A batch of keys to resolve for the signed-in person. */
export const ResolveLinksInput = Schema.Struct({
  keys: Schema.Array(Schema.String.check(Schema.isMaxLength(EXTERNAL_KEY_MAX))).check(
    Schema.isMaxLength(LINK_LIMITS.keysPerRequest),
  ),
})
export type ResolveLinksInput = typeof ResolveLinksInput.Type

/** What the person may know of each key asked for, by key. */
export const ResolvedLinks = Schema.Record(Schema.String, LinkView)

/** Addresses the signed-in person is writing, for the composer's cards before they save. */
export const PreviewLinksInput = Schema.Struct({
  addresses: Schema.Array(Schema.String.check(Schema.isMaxLength(LINK_LIMITS.addressLength))).check(
    Schema.isMaxLength(LINK_LIMITS.addressesPerPreview),
  ),
})
export type PreviewLinksInput = typeof PreviewLinksInput.Type

/** One previewed address that a running provider recognises: its key and what the person sees. */
export const LinkPreview = Schema.Struct({ url: Schema.String, key: Schema.String, view: LinkView })
export type LinkPreview = typeof LinkPreview.Type

export const LinkSearchQuery = Schema.Struct({
  component: Schema.String.check(Schema.isMaxLength(40)),
  link: Schema.String.check(Schema.isMaxLength(40)),
  q: Schema.String.check(Schema.isMaxLength(LINK_LIMITS.queryLength)),
  limit: Schema.optionalKey(Schema.NumberFromString),
})
export type LinkSearchQuery = typeof LinkSearchQuery.Type

export const LinkSearchResult = Schema.Struct({
  url: Schema.String,
  key: Schema.String,
  card: LinkCard,
})

export const LinkBacklinksQuery = Schema.Struct({ key: ExternalKey })
