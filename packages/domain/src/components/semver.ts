/**
 * The part of Semantic Versioning a component manifest needs: exact versions (`1.2.0`) and the
 * `engines.audit` range they are checked against. Ranges follow npm's syntax: comparators
 * (`>=3.0.0 <4`), `||`, hyphen ranges (`1.0.0 - 2.0.0`), carets, tildes and `x`/`*` wildcards.
 * A pre-release version satisfies a range only through a comparator written with a pre-release on
 * the same `major.minor.patch`, as npm does.
 */

export interface Version {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: ReadonlyArray<string | number>
}

const NUMBER = "0|[1-9]\\d*"
const IDENTIFIER = "(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)"
const VERSION = new RegExp(
  `^(${NUMBER})\\.(${NUMBER})\\.(${NUMBER})(?:-(${IDENTIFIER}(?:\\.${IDENTIFIER})*))?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$`,
)

const prereleaseParts = (text: string) =>
  text.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))

/** A full version such as `1.2.0` or `2.0.0-beta.1`; `null` when it is not one. */
export const parseVersion = (text: string): Version | null => {
  const match = VERSION.exec(text)
  if (match === null) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : prereleaseParts(match[4]),
  }
}

const comparePrerelease = (
  a: ReadonlyArray<string | number>,
  b: ReadonlyArray<string | number>,
): number => {
  // A release sorts after its pre-releases.
  if (a.length === 0 || b.length === 0) return b.length - a.length
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index]
    const right = b[index]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (left === right) continue
    if (typeof left === "number" && typeof right === "number") return left < right ? -1 : 1
    if (typeof left === "number") return -1
    if (typeof right === "number") return 1
    return left < right ? -1 : 1
  }
  return 0
}

/** Negative, zero or positive as `a` is lower than, equal to or higher than `b`. */
export const compareVersions = (a: Version, b: Version): number => {
  const release = a.major - b.major || a.minor - b.minor || a.patch - b.patch
  return release === 0 ? comparePrerelease(a.prerelease, b.prerelease) : Math.sign(release)
}

interface Comparator {
  readonly operator: "<" | "<=" | ">" | ">=" | "="
  readonly version: Version
  /** Written with a pre-release, which lets pre-releases of the same `major.minor.patch` in. */
  readonly prerelease?: true
}

/** `x`, `X` and `*` are wildcards, and so is a missing part. */
const PARTIAL = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9a-zA-Z.-]+))?$/

const isWild = (part: string | undefined) =>
  part === undefined || part === "x" || part === "X" || part === "*"

/** The lowest pre-release of a version: the bound just below it. */
const floor = (major: number, minor: number, patch: number): Version => ({
  major,
  minor,
  patch,
  prerelease: [0],
})

/** The comparators one operator and partial version stand for; `null` when it cannot parse. */
const expand = (operator: string, text: string): ReadonlyArray<Comparator> | null => {
  const match = PARTIAL.exec(text)
  if (match === null) return null
  // `*` and `x` match every release.
  if (isWild(match[1])) return []
  const major = Number(match[1])
  const minor = isWild(match[2]) ? null : Number(match[2])
  const patch = minor === null || isWild(match[3]) ? null : Number(match[3])
  const prerelease = patch === null || match[4] === undefined ? [] : prereleaseParts(match[4])
  const low: Version = { major, minor: minor ?? 0, patch: patch ?? 0, prerelease }
  const tagged = prerelease.length > 0 ? ({ prerelease: true } as const) : {}
  // The first version past the wildcard part: `1.x` → `2.0.0-0`, `1.2.x` → `1.3.0-0`.
  const next =
    minor === null ? floor(major + 1, 0, 0) : patch === null ? floor(major, minor + 1, 0) : null
  switch (operator) {
    case "^": {
      const upper =
        major > 0 || minor === null
          ? floor(major + 1, 0, 0)
          : minor > 0 || patch === null
            ? floor(0, minor + 1, 0)
            : floor(0, 0, patch + 1)
      return [
        { operator: ">=", version: low, ...tagged },
        { operator: "<", version: upper },
      ]
    }
    case "~":
      return [
        { operator: ">=", version: low, ...tagged },
        {
          operator: "<",
          version: minor === null ? floor(major + 1, 0, 0) : floor(major, minor + 1, 0),
        },
      ]
    case "":
    case "=":
      return next === null
        ? [{ operator: "=", version: low, ...tagged }]
        : [
            { operator: ">=", version: low },
            { operator: "<", version: next },
          ]
    case ">":
      return [
        next === null
          ? { operator: ">", version: low, ...tagged }
          : { operator: ">=", version: next },
      ]
    case ">=":
      return [{ operator: ">=", version: low, ...tagged }]
    case "<":
      return [
        next === null
          ? { operator: "<", version: low, ...tagged }
          : { operator: "<", version: floor(major, minor ?? 0, 0) },
      ]
    case "<=":
      return [
        next === null
          ? { operator: "<=", version: low, ...tagged }
          : { operator: "<", version: next },
      ]
    default:
      return null
  }
}

const COMPARATOR = /^(<=|>=|<|>|=|\^|~)?(\S+)$/

/** One `||` alternative: comparators that must all hold. */
const parseSet = (text: string): ReadonlyArray<Comparator> | null => {
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(text.trim())
  if (hyphen !== null) {
    const low = expand(">=", hyphen[1]!)
    const high = expand("<=", hyphen[2]!)
    return low === null || high === null ? null : [...low, ...high]
  }
  const tokens = text
    .trim()
    // `>= 1.2.0` is one comparator.
    .replaceAll(/(<=|>=|<|>|=|\^|~)\s+/g, "$1")
    .split(/\s+/)
    .filter((token) => token.length > 0)
  const comparators: Array<Comparator> = []
  for (const token of tokens) {
    const match = COMPARATOR.exec(token)
    const expanded = match === null ? null : expand(match[1] ?? "", match[2]!)
    if (expanded === null) return null
    comparators.push(...expanded)
  }
  return comparators
}

export type Range = ReadonlyArray<ReadonlyArray<Comparator>>

/** A range such as `>=3.0.0 <4`; `null` when it does not parse. */
export const parseRange = (text: string): Range | null => {
  if (text.trim().length === 0 || text.length > 256) return null
  const sets: Array<ReadonlyArray<Comparator>> = []
  for (const alternative of text.split("||")) {
    const set = parseSet(alternative)
    if (set === null) return null
    sets.push(set)
  }
  return sets
}

const holds = ({ operator, version }: Comparator, candidate: Version): boolean => {
  const order = compareVersions(candidate, version)
  switch (operator) {
    case "<":
      return order < 0
    case "<=":
      return order <= 0
    case ">":
      return order > 0
    case ">=":
      return order >= 0
    case "=":
      return order === 0
  }
}

/** Whether `candidate` lies in `range`. */
export const satisfies = (candidate: Version, range: Range): boolean =>
  range.some(
    (set) =>
      set.every((comparator) => holds(comparator, candidate)) &&
      (candidate.prerelease.length === 0 ||
        set.some(
          ({ prerelease, version }) =>
            prerelease === true &&
            version.major === candidate.major &&
            version.minor === candidate.minor &&
            version.patch === candidate.patch,
        )),
  )

/**
 * Whether every alternative of `range` has an upper bound, so no later major satisfies it by
 * accident (`>=3.0.0 <4`, `^3.1.0`, `3.x`; not `>=3.0.0`).
 */
export const isBounded = (range: Range): boolean =>
  range.length > 0 &&
  range.every((set) =>
    set.some(({ operator }) => operator === "<" || operator === "<=" || operator === "="),
  )
