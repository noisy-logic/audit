/**
 * The registry pages add their palette commands and connection claims to, across a navigation (a
 * Solid transition): what a page that left took out stays out once the next page is in.
 */
import "../../../packages/web-core/test/dom.ts"
import { describe, expect, test } from "bun:test"
import { createResource, createRoot, createSignal, Show, startTransition, Suspense } from "solid-js"
import { render } from "../../../packages/kit/test/dom.ts"
import { createRegistry } from "../src/lib/reactive.ts"

describe("createRegistry", () => {
  test("a page that leaves while the next one loads in a navigation is not put back", async () => {
    const registry = createRegistry<string>()
    // The page that leaves, apart from the navigation (the frame's part of the last page).
    const leave = createRoot((dispose) => {
      registry.add("board")
      return dispose
    })
    const answer = Promise.withResolvers<string>()
    let asked = false
    const List = () => {
      registry.add("list")
      // The next page waits on its data, so the navigation stays open until it is in.
      const [data] = createResource(() => {
        asked = true
        return answer.promise
      })
      return <p>{data()}</p>
    }
    const [next, setNext] = createSignal(false)
    const shown = render(() => (
      <Suspense fallback={<p>loading</p>}>
        <Show when={next()}>
          <List />
        </Show>
      </Suspense>
    ))
    const navigation = startTransition(() => setNext(true))
    // The transition draws the next page on its own turn; its data is still on its way.
    await Promise.resolve()
    expect(asked).toBe(true)
    leave()
    answer.resolve("list drawn")
    await navigation
    expect(shown.container.textContent).toBe("list drawn")
    expect(createRoot(() => registry.items())).toEqual(["list"])
    setNext(false)
    expect(createRoot(() => registry.items())).toEqual([])
  })
})
