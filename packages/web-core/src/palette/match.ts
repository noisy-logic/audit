/**
 * How the command palette narrows and ranks what it offers: commands and pages filtered by the
 * words typed, search results after them, and the row highlighted before the person moves it.
 */

/** How long typing must pause before the palette searches. */
export const SEARCH_DELAY_MS = 150

/** Whether every word of `query` starts a word of `texts` (a label and its keywords). */
export const matchesQuery = (texts: ReadonlyArray<string>, query: string): boolean => {
  const words = texts.join(" ").toLowerCase().split(/\s+/)
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((part) => part !== "")
    .every((part) => words.some((word) => word.startsWith(part)))
}

/**
 * A task named by its project's key and number, written loosely ("eng 40", "eng40"), as the key
 * the search knows ("ENG-40"); any other query as it is.
 */
export const taskKeyQuery = (query: string, projectKeys: ReadonlyArray<string>): string => {
  const match = /^([a-z][a-z0-9]*?)[\s-]*(\d+)$/i.exec(query.trim())
  if (match === null) return query
  const wanted = match[1]?.toLowerCase()
  const key = projectKeys.find((candidate) => candidate.toLowerCase() === wanted)
  return key === undefined ? query : `${key}-${match[2]}`
}

/** The open project's hits first, each part in the order the search ranked it. */
export const openProjectFirst = <Hit extends { readonly projectId: string | null }>(
  hits: ReadonlyArray<Hit>,
  projectId: string | undefined,
): ReadonlyArray<Hit> =>
  projectId === undefined
    ? hits
    : [
        ...hits.filter((hit) => hit.projectId === projectId),
        ...hits.filter((hit) => hit.projectId !== projectId),
      ]

/** Keys with which the person moves the highlighted row themselves. */
const MOVE_KEYS: Readonly<Record<string, true>> = {
  ArrowDown: true,
  ArrowUp: true,
  Home: true,
  End: true,
  PageDown: true,
  PageUp: true,
}

/** Whether a key moves the highlight: arrows, Home, End, pages, or Ctrl with j, k, n or p. */
export const movesHighlight = (event: Pick<KeyboardEvent, "key" | "ctrlKey">): boolean =>
  MOVE_KEYS[event.key] === true || (event.ctrlKey && /^[jknp]$/.test(event.key))

/**
 * Which row is highlighted when the person has not moved it: a command whose name is exactly the
 * query, else the first search result, else the list's own pick (`undefined`, the first row).
 */
export const preferredRow = (
  query: string,
  commands: ReadonlyArray<{ readonly value: string; readonly label: string }>,
  firstHit: string | undefined,
): string | undefined => {
  const wanted = query.trim().toLocaleLowerCase()
  if (wanted === "") return firstHit
  return commands.find((command) => command.label.toLocaleLowerCase() === wanted)?.value ?? firstHit
}

/**
 * Whether Enter must wait for the results of the query typed: they are on their way (typing has
 * not settled, or the search runs), the person has not picked a row and no command is named
 * exactly. Enter then opens the first result once it is in, not whatever was first before.
 */
export const awaitsResults = (state: {
  readonly query: string
  /** The query the last search ran for. */
  readonly searched: string
  readonly fetching: boolean
  readonly moved: boolean
  /** `preferredRow`'s answer. */
  readonly preferred: string | undefined
  /** Search result rows start with this. */
  readonly hitPrefix: string
}): boolean => {
  const query = state.query.trim()
  const exactCommand = state.preferred !== undefined && !state.preferred.startsWith(state.hitPrefix)
  return (
    query !== "" && (state.searched !== query || state.fetching) && !state.moved && !exactCommand
  )
}
