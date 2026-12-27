/**
 * Addresses and keys. A key names what an address points at, by the repository's numeric id once
 * the repository is known to be public (`github.com/@1296269/issue/12`), so it stays the same when
 * the repository is renamed or transferred; an address of any other repository is keyed by its
 * name (`github.com/octo/repo/issue/12`), which keeps resolving through every name it had here and
 * GitHub's redirects, and tells nobody whether it exists.
 * Parsing is synchronous and reads only memory, as the host requires.
 */

export type Ref =
  | { readonly kind: "repo" }
  | { readonly kind: "issue" | "pull"; readonly number: number }
  | { readonly kind: "commit"; readonly sha: string }
  | { readonly kind: "release"; readonly tag: string }
  | { readonly kind: "comment" | "review-comment"; readonly id: number }
  /** `path` is the ref and file path as in the address, percent-encoded; `lines` like `L3-L9`. */
  | { readonly kind: "file"; readonly path: string; readonly lines: string | null }

export type RepoName = { readonly id: number } | { readonly owner: string; readonly name: string }

export interface Target {
  readonly host: string
  readonly repo: RepoName
  readonly ref: Ref
}

/** First path segments on github.com that are pages, not owners. */
const RESERVED = new Set([
  "about",
  "account",
  "apps",
  "codespaces",
  "collections",
  "contact",
  "customer-stories",
  "dashboard",
  "enterprise",
  "enterprises",
  "events",
  "explore",
  "features",
  "issues",
  "login",
  "logout",
  "marketplace",
  "new",
  "notifications",
  "orgs",
  "organizations",
  "pricing",
  "pulls",
  "search",
  "security",
  "settings",
  "site",
  "sponsors",
  "stars",
  "team",
  "topics",
  "trending",
  "users",
  "api",
  "_",
  "github-copilot",
])

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,38})$/
/** `.` and `..` are path segments, never names: they would name another place in a path. */
const NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/
const NUMBER = /^[1-9][0-9]{0,9}$/
const SHA = /^[0-9a-f]{7,40}$/
const LINES = /^L([1-9][0-9]{0,6})(?:-L([1-9][0-9]{0,6}))?$/
const MAX_KEY = 300

/** Whether an owner and a name can be a repository's, as an address of ours or GitHub's names it. */
export const isRepoName = (owner: string, name: string): boolean =>
  OWNER.test(owner) && NAME.test(name)

export const repoPart = (repo: RepoName) =>
  "id" in repo ? `@${repo.id}` : `${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`

export const formatKey = (target: Target): string => {
  const base = `${target.host}/${repoPart(target.repo)}`
  const ref = target.ref
  switch (ref.kind) {
    case "repo":
      return base
    case "issue":
    case "pull":
      return `${base}/${ref.kind}/${ref.number}`
    case "commit":
      return `${base}/commit/${ref.sha}`
    case "release":
      return `${base}/release/${encodeURIComponent(ref.tag)}`
    case "comment":
    case "review-comment":
      return `${base}/${ref.kind}/${ref.id}`
    case "file":
      return `${base}/blob/${ref.path}${ref.lines === null ? "" : `#${ref.lines}`}`
  }
}

/** What an address points at on one of `hosts`, or `null`. */
export const parseAddress = (
  url: URL,
  hosts: ReadonlySet<string>,
  repositoryId: (host: string, owner: string, name: string) => number | undefined,
): Target | null => {
  let host = url.hostname.toLowerCase()
  if (host === "www.github.com") host = "github.com"
  if (url.protocol !== "https:" || !hosts.has(host) || url.port !== "") return null
  const segments = url.pathname.split("/").filter((segment) => segment !== "")
  const [owner, rawName, ...rest] = segments
  if (owner === undefined || rawName === undefined) return null
  const name = rawName.endsWith(".git") ? rawName.slice(0, -4) : rawName
  if (!isRepoName(owner, name) || RESERVED.has(owner.toLowerCase())) return null
  const ref = refOf(rest, url.hash)
  if (ref === null) return null
  const id = repositoryId(host, owner.toLowerCase(), name.toLowerCase())
  const target: Target = { host, repo: id === undefined ? { owner, name } : { id }, ref }
  return formatKey(target).length <= MAX_KEY ? target : null
}

const refOf = (rest: ReadonlyArray<string>, hash: string): Ref | null => {
  const [section, value, ...more] = rest
  if (section === undefined) return { kind: "repo" }
  if ((section === "issues" || section === "pull") && value !== undefined && NUMBER.test(value)) {
    const comment = /^#issuecomment-([1-9][0-9]{0,15})$/.exec(hash)
    if (comment !== null) return { kind: "comment", id: Number(comment[1]) }
    const review = /^#discussion_r([1-9][0-9]{0,15})$/.exec(hash)
    if (review !== null && section === "pull")
      return { kind: "review-comment", id: Number(review[1]) }
    if (
      section === "pull" &&
      more[0] === "commits" &&
      more[1] !== undefined &&
      SHA.test(more[1].toLowerCase())
    ) {
      return { kind: "commit", sha: more[1].toLowerCase() }
    }
    return { kind: section === "issues" ? "issue" : "pull", number: Number(value) }
  }
  if (section === "commit" && value !== undefined && SHA.test(value.toLowerCase())) {
    return { kind: "commit", sha: value.toLowerCase() }
  }
  if (section === "releases" && value === "tag" && more.length > 0) {
    try {
      return { kind: "release", tag: decodeURIComponent(more.join("/")) }
    } catch {
      return null
    }
  }
  if (section === "blob" && value !== undefined && more.length > 0) {
    const lines = hash.startsWith("#") && LINES.test(hash.slice(1)) ? hash.slice(1) : null
    return { kind: "file", path: [value, ...more].join("/"), lines }
  }
  return null
}

/** The target of one of our keys, or `null` for anything else. */
export const parseKey = (key: string): Target | null => {
  const hashAt = key.indexOf("#")
  const [path, hash] = hashAt === -1 ? [key, ""] : [key.slice(0, hashAt), key.slice(hashAt + 1)]
  const [host, first, ...rest] = path.split("/")
  if (host === undefined || first === undefined || host === "") return null
  let repo: RepoName
  let tail: ReadonlyArray<string>
  if (first.startsWith("@")) {
    if (!NUMBER.test(first.slice(1))) return null
    repo = { id: Number(first.slice(1)) }
    tail = rest
  } else {
    const [name, ...after] = rest
    if (name === undefined || !isRepoName(first, name)) return null
    repo = { owner: first, name }
    tail = after
  }
  const [kind, value, ...more] = tail
  let ref: Ref | null = null
  if (kind === undefined) ref = { kind: "repo" }
  else if ((kind === "issue" || kind === "pull") && value !== undefined && NUMBER.test(value)) {
    ref = { kind, number: Number(value) }
  } else if (
    (kind === "comment" || kind === "review-comment") &&
    value !== undefined &&
    NUMBER.test(value)
  ) {
    ref = { kind, id: Number(value) }
  } else if (kind === "commit" && value !== undefined && SHA.test(value)) ref = { kind, sha: value }
  else if (kind === "release" && value !== undefined && more.length === 0) {
    try {
      ref = { kind, tag: decodeURIComponent(value) }
    } catch {
      return null
    }
  } else if (kind === "blob" && value !== undefined && more.length > 0) {
    ref = { kind: "file", path: [value, ...more].join("/"), lines: LINES.test(hash) ? hash : null }
  }
  return ref === null ? null : { host, repo, ref }
}

/** The ways to split a file address's `ref/path` into a ref and a path, shortest ref first. */
export const fileSplits = (
  path: string,
): ReadonlyArray<{ readonly ref: string; readonly file: string }> => {
  const parts = path.split("/").map((part) => {
    try {
      return decodeURIComponent(part)
    } catch {
      return part
    }
  })
  const splits: Array<{ ref: string; file: string }> = []
  for (let at = 1; at < parts.length && splits.length < 4; at++) {
    splits.push({ ref: parts.slice(0, at).join("/"), file: parts.slice(at).join("/") })
  }
  return splits
}
