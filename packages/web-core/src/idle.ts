/**
 * Work a page does after its content: it waits for the browser to be idle, so the first frames
 * go to what the person came for. `timeout` bounds the wait on a page that never goes idle.
 * Browsers without `requestIdleCallback` (Safari) wait a short moment instead. Returns a function
 * that cancels the work if it has not run.
 */
export const whenIdle = (work: () => void, timeout = 2000): (() => void) => {
  if (typeof requestIdleCallback === "function") {
    const handle = requestIdleCallback(() => work(), { timeout })
    return () => cancelIdleCallback(handle)
  }
  const handle = setTimeout(work, 300)
  return () => clearTimeout(handle)
}
