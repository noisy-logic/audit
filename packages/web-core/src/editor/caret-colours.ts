/**
 * Co-editors' caret colours. Each person keeps one of five slots, picked from their id. Presence
 * carries the slot as a six-digit hex, the only colour format Yjs carets accept. Each reader draws
 * the slot from their own theme's tokens (`.collab-caret-<n>` in `rich-text.css`), with label text
 * at 4.5:1 or more on it, so a dark reader never gets a light reader's colours.
 */

/** The hex each slot travels as, in the light theme's colours, which tell the slots apart. */
const SLOT_KEYS = ["#4f46e5", "#2563eb", "#0f766e", "#a16207", "#c81e1e"] as const

/** The hex `userId`'s caret travels as. */
export const caretColour = (userId: string): string => {
  let hash = 0
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return SLOT_KEYS[Math.abs(hash) % SLOT_KEYS.length]!
}

/** The class drawing the caret of `color` in this theme; a colour from elsewhere gets the first. */
export const caretClass = (color: unknown): string => {
  const slot = SLOT_KEYS.indexOf(color as (typeof SLOT_KEYS)[number])
  return `collab-caret-${slot === -1 ? 0 : slot}`
}
