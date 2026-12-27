/**
 * The realtime positions API responses carry (`x-realtime-position: <connection id>:<sequence>`):
 * a response's data reflects every event up to its sequence. Kept apart from `realtime.ts`, which
 * loads with the signed-in app, because every API call reports here.
 *
 * The realtime connection resumes from the oldest position it has not covered yet, so the events
 * between a read and the socket opening are replayed instead of every live query being fetched
 * again, and a response that arrives later from before what the connection covers asks it to
 * reach further back.
 */

export interface Position {
  readonly connectionId: string
  readonly seq: number
}

let oldest: Position | undefined
const listeners = new Set<(position: Position) => void>()

/** Parses the header; `undefined` for anything else. */
export const parsePosition = (header: string | null): Position | undefined => {
  if (header === null) return undefined
  const split = header.lastIndexOf(":")
  const seq = Number(header.slice(split + 1))
  if (split <= 0 || !Number.isSafeInteger(seq) || seq < 0) return undefined
  return { connectionId: header.slice(0, split), seq }
}

/** Called for every API response. */
export const notePosition = (header: string | null): void => {
  const position = parsePosition(header)
  if (position === undefined) return
  if (
    oldest === undefined ||
    position.connectionId !== oldest.connectionId ||
    position.seq < oldest.seq
  ) {
    oldest = position
  }
  for (const listener of listeners) listener(position)
}

/**
 * The oldest position seen since the last call, which clears it: the connection about to open
 * must cover it.
 */
export const takeOldestPosition = (): Position | undefined => {
  const taken = oldest
  oldest = undefined
  return taken
}

/** Every position as responses arrive; returns the unsubscribe. */
export const onPosition = (listener: (position: Position) => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
