/**
 * What Solid Query's `useQuery` puts in its store: a copy of the cache's data, never the cache's
 * own objects.
 *
 * A Solid store keeps its signals on the objects it wraps (`$PROXY`, `$NODE`), and each signal
 * lists the computations that read it. On the cache's own objects, which live as long as the cache
 * holds them and, with structural sharing, across refetches, those lists piled up and held the
 * pages that had read them long after they left. On a copy they go with the store that made it.
 *
 * The copy keeps what did not change: a part of the new data that is the same object as a part
 * of the data copied last time (an unchanged row, see `shareStructure`) keeps its earlier copy,
 * so rows keyed by object keep their identity across refetches as they did before.
 */

/** The cache's object each copy was made from. */
const sourceOf = new WeakMap<object, object>()

const isPlain = (value: object): value is Record<string, unknown> => {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Each copy in `copy`, by the cache's object it was made from. */
const index = (copy: unknown, kept: Map<object, unknown>) => {
  if (typeof copy !== "object" || copy === null) return
  const source = sourceOf.get(copy)
  if (source === undefined || kept.has(source)) return
  kept.set(source, copy)
  for (const part of Object.values(copy)) index(part, kept)
}

const copyOf = (value: unknown, kept: Map<object, unknown>): unknown => {
  if (typeof value !== "object" || value === null) return value
  if (kept.has(value)) return kept.get(value)
  let copy: object
  if (Array.isArray(value)) copy = value.map((item: unknown) => copyOf(item, kept))
  else if (isPlain(value)) {
    const fields: Record<string, unknown> = {}
    for (const key in value) fields[key] = copyOf(value[key], kept)
    copy = fields
  } else {
    // A store wraps plain objects and arrays only: a `Date` or a class goes in as it is.
    return value
  }
  sourceOf.set(copy, value)
  kept.set(value, copy)
  return copy
}

/** Solid Query's `reconcile` option: `next` as the store should hold it, given what it holds. */
export const copyForStore = (previous: unknown, next: unknown): unknown => {
  if (typeof previous === "object" && previous !== null && sourceOf.get(previous) === next) {
    return previous
  }
  const kept = new Map<object, unknown>()
  index(previous, kept)
  return copyOf(next, kept)
}
