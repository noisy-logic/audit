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

/** API requests sent and not answered yet: their answers will bring positions. */
let inFlight = 0
const waiting = new Set<() => void>()
const wake = () => {
  for (const resolve of waiting) resolve()
  waiting.clear()
}
listeners.add(wake)

/** Counts `answer` as out until it settles. */
export const trackAnswer = (answer: Promise<unknown>): void => {
  inFlight += 1
  const settle = () => {
    inFlight -= 1
    if (inFlight === 0) wake()
  }
  answer.then(settle, settle)
}

/**
 * Settles once a position is known to resume from: at once when one is, or when no answer is out
 * that could bring one; else at the next position, or at the end of `maxMs`. A first connection
 * opened before the page's first answers arrive would have nothing to resume from, and would fetch
 * every live list again that those very answers just brought.
 */
export const positionOrIdle = (maxMs: number): Promise<void> => {
  if (oldest !== undefined || inFlight === 0) return Promise.resolve()
  const { promise, resolve } = Promise.withResolvers<void>()
  const timer = setTimeout(resolve, maxMs)
  waiting.add(resolve)
  return promise.finally(() => {
    clearTimeout(timer)
    waiting.delete(resolve)
  })
}

// The page's boot script starts the first reads before this module loads (`preload.ts`): their
// positions count from the moment they arrive, whether or not the app has taken them yet.
for (const answer of Object.values(globalThis.auditPreloaded ?? {})) {
  const noted = answer.then((response) => notePosition(response.headers.get("x-realtime-position")))
  trackAnswer(noted)
}
