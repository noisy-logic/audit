/**
 * Fold state of one document for one person: block key → folded. Kept in this browser's
 * localStorage under a key naming both, never in the shared Yjs document, so folding a section
 * changes nothing for anyone else. Apart from the `Folding` extension, so a page can ask whether a
 * doc has folds without loading the editor.
 */
export type Folds = Readonly<Record<string, boolean>>

export const readFolds = (storageKey: string | null): Folds => {
  if (storageKey === null || typeof localStorage === "undefined") return {}
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}")
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    )
  } catch {
    return {}
  }
}

export const writeFolds = (storageKey: string | null, folds: Folds) => {
  if (storageKey === null || typeof localStorage === "undefined") return
  if (Object.keys(folds).length === 0) localStorage.removeItem(storageKey)
  else localStorage.setItem(storageKey, JSON.stringify(folds))
}
