/**
 * Which Home sections get a card and which a one-line row. A section with rows (or an error) gets a
 * card; an empty one a line. While a section loads, it takes the shape it had the last time Home
 * loaded in this browser, so the placeholder grid matches the loaded one instead of jumping from
 * three cards to two cards and a line.
 */

const LAYOUT_KEY = "audit.home.layout"

/** Section id → whether it had rows when it last loaded. */
export type HomeLayout = Readonly<Record<string, boolean>>

export interface LayoutSection {
  readonly id: string
  readonly query: { readonly isPending: boolean; readonly isError: boolean }
  readonly rows: ReadonlyArray<unknown>
}

/** Splits `sections` into cards and lines; a loading section follows `remembered`, else a card. */
export const splitSections = <S extends LayoutSection>(
  sections: ReadonlyArray<S>,
  remembered: HomeLayout,
): { readonly cards: ReadonlyArray<S>; readonly lines: ReadonlyArray<S> } => {
  const cards: S[] = []
  const lines: S[] = []
  for (const section of sections) {
    const card = section.query.isPending
      ? (remembered[section.id] ?? true)
      : section.query.isError || section.rows.length > 0
    ;(card ? cards : lines).push(section)
  }
  return { cards, lines }
}

/** The layout of the last load, or none. */
export const readHomeLayout = (): HomeLayout => {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY)
    const parsed: unknown = raw === null ? null : JSON.parse(raw)
    return typeof parsed === "object" && parsed !== null ? (parsed as HomeLayout) : {}
  } catch {
    return {}
  }
}

/** Records which loaded sections had rows, for the next visit's placeholders. */
export const saveHomeLayout = (sections: ReadonlyArray<LayoutSection>): void => {
  const loaded = sections.filter((section) => !section.query.isPending && !section.query.isError)
  if (loaded.length === 0) return
  const next = { ...readHomeLayout() }
  for (const section of loaded) next[section.id] = section.rows.length > 0
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(next))
  } catch {
    // Without storage the placeholders are cards, as on a first visit.
  }
}
