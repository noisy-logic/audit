/**
 * Parts whose code loads on demand (Solid's `lazy`, patched in `patches/`): two places that wait
 * for the same code do not depend on each other.
 */
import "../../../packages/web-core/test/dom.ts"
import { expect, test } from "bun:test"
import { type Component, createSignal, lazy, Show, Suspense } from "solid-js"
import { render } from "../../../packages/kit/test/dom.ts"

test("a part shows in its second place when the first goes while the code still loads", async () => {
  const code = Promise.withResolvers<{ default: Component }>()
  const Part = lazy(() => code.promise)
  const [first, setFirst] = createSignal(true)
  const [second, setSecond] = createSignal(false)
  render(() => (
    <>
      <Show when={first()}>
        <Suspense fallback={<p>waiting one</p>}>
          <Part />
        </Suspense>
      </Show>
      <Show when={second()}>
        <Suspense fallback={<p>waiting two</p>}>
          <Part />
        </Suspense>
      </Show>
    </>
  ))
  // A doc that moves to its project's address: the new page is there before the old one goes.
  setSecond(true)
  setFirst(false)
  expect(document.body.textContent).toContain("waiting two")
  code.resolve({ default: () => <p>the part</p> })
  await new Promise((resolve) => setTimeout(resolve))
  expect(document.body.textContent).toContain("the part")
  expect(document.body.textContent).not.toContain("waiting")
})
