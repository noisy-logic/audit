/**
 * Which of these projects share their name with another of them ("Engineering" twice, in any case):
 * where both are shown, such a row shows its address too, the one thing that tells them apart.
 */
export const sharesName = (
  projects: ReadonlyArray<{ readonly name: string | null }>,
): ((project: { readonly name: string | null }) => boolean) => {
  const fold = (name: string) => name.trim().toLocaleLowerCase()
  const counts = new Map<string, number>()
  for (const { name } of projects) {
    if (name !== null) counts.set(fold(name), (counts.get(fold(name)) ?? 0) + 1)
  }
  return ({ name }) => name !== null && (counts.get(fold(name)) ?? 0) > 1
}
