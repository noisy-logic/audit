/**
 * A page the service worker asks an open tab to show (a notification was clicked): the tab moves
 * there with its router, without a reload, and answers on the message's port so the worker knows it
 * did. A tab running an older build does not answer, and the worker loads the page in it instead.
 * Imported by the worker too: nothing here may pull in app code.
 */

export const NAVIGATE_MESSAGE = "audit:navigate"

/** How long the worker waits for the tab's answer before loading the page itself. */
export const NAVIGATE_ANSWER_MS = 1_000

interface WindowClient {
  readonly url: string
  focus(): Promise<unknown>
  navigate(url: string): Promise<unknown>
  postMessage(message: unknown, transfer: Array<MessagePort>): void
}

/** Worker side: shows `url` in `client`, by its router when the tab answers, by loading it when not. */
export const showInClient = async (client: WindowClient, url: string): Promise<void> => {
  const channel = new MessageChannel()
  const { promise: answered, resolve } = Promise.withResolvers<boolean>()
  channel.port1.addEventListener("message", () => resolve(true))
  channel.port1.start()
  const timer = setTimeout(() => resolve(false), NAVIGATE_ANSWER_MS)
  client.postMessage({ type: NAVIGATE_MESSAGE, url }, [channel.port2])
  const handled = await answered
  clearTimeout(timer)
  channel.port1.close()
  if (!handled) await client.navigate(url).catch(() => undefined)
}

/** Tab side: follows the worker's navigation messages with `navigate` (a same-origin path). */
export const followWorkerNavigation = (
  container: Pick<ServiceWorkerContainer, "addEventListener">,
  navigate: (path: string) => void,
): void => {
  container.addEventListener("message", (event: MessageEvent<unknown>) => {
    const data = event.data
    if (
      typeof data !== "object" ||
      data === null ||
      !("type" in data) ||
      data.type !== NAVIGATE_MESSAGE ||
      !("url" in data) ||
      typeof data.url !== "string" ||
      !data.url.startsWith("/") ||
      data.url.startsWith("//")
    )
      return
    navigate(data.url)
    event.ports[0]?.postMessage("done")
  })
}
