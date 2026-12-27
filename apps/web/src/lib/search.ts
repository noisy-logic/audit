/**
 * A route's `validateSearch` that hands the page only what `validate` kept. TanStack Router
 * spreads a route's validated search over the whole address, so a value `validate` dropped (a
 * filter the server refuses, an unknown key) still reached the page and its requests: every key
 * of the address that `validate` did not keep is set to `undefined` instead. For routes without
 * children only, whose keys it would hide.
 */
export const strictSearch =
  <T extends object>(validate: (search: Record<string, unknown>) => T) =>
  (search: Record<string, unknown>): T => {
    const kept = validate(search)
    const dropped: Record<string, undefined> = {}
    for (const key of Object.keys(search)) if (!(key in kept)) dropped[key] = undefined
    return { ...dropped, ...kept }
  }
