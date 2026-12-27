import { describe, expect, test } from "bun:test"
import { followWorkerNavigation, NAVIGATE_ANSWER_MS, showInClient } from "./worker-navigation.ts"

/** A tab as the worker sees it, delivering messages to `container` as the browser does. */
const tab = (container: EventTarget | null) => {
  const loaded: Array<string> = []
  return {
    loaded,
    client: {
      url: "https://audit.example/docs",
      focus: async () => undefined,
      navigate: async (url: string) => {
        loaded.push(url)
      },
      postMessage: (message: unknown, transfer: Array<MessagePort>) => {
        container?.dispatchEvent(new MessageEvent("message", { data: message, ports: transfer }))
      },
    },
  }
}

describe("opening a component's notification", () => {
  test("moves the open tab with its router, without loading the page", async () => {
    const container = new EventTarget()
    const routed: Array<string> = []
    followWorkerNavigation(container, (path) => routed.push(path))
    const { client, loaded } = tab(container)
    await showInClient(client, "/x/mail/threads/1")
    expect(routed).toEqual(["/x/mail/threads/1"])
    expect(loaded).toEqual([])
  })

  test("loads the page in a tab that does not answer, as an older build", async () => {
    const { client, loaded } = tab(null)
    const started = Date.now()
    await showInClient(client, "/x/mail/threads/1")
    expect(loaded).toEqual(["/x/mail/threads/1"])
    expect(Date.now() - started).toBeGreaterThanOrEqual(NAVIGATE_ANSWER_MS - 50)
  })

  test("ignores messages that are not a same-origin path", () => {
    const container = new EventTarget()
    const routed: Array<string> = []
    followWorkerNavigation(container, (path) => routed.push(path))
    for (const url of ["//evil.example/x", "https://evil.example/", 3])
      container.dispatchEvent(
        new MessageEvent("message", { data: { type: "audit:navigate", url } }),
      )
    expect(routed).toEqual([])
  })
})
