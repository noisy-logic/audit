/**
 * Reciprocal rank fusion over ranked lists (rank starts at 1). Ties are broken by key so the
 * order is deterministic. `k` is the standard damping constant. Search fuses its own ranking with
 * every contributed one this way.
 */
export const rrf = (
  lists: ReadonlyArray<ReadonlyArray<string>>,
  k = 60,
): ReadonlyArray<{ readonly key: string; readonly score: number }> => {
  const scores = new Map<string, number>()
  for (const list of lists) {
    list.forEach((key, index) => {
      scores.set(key, (scores.get(key) ?? 0) + 1 / (k + index + 1))
    })
  }
  return [...scores.entries()]
    .map(([key, score]) => ({ key, score }))
    .toSorted((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}
