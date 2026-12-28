/**
 * A page once drawn stays while parts of it load (`stayShown`). It reaches into what Solid's
 * `Suspense` keeps in its context: an update of Solid that moves it fails here.
 */
import "../../../packages/web-core/test/dom.ts"
import { expect, test } from "bun:test"
import { createResource, createSignal, Show, Suspense } from "solid-js"
import { render } from "../../../packages/kit/test/dom.ts"
import { stayShown } from "../src/lib/stay-shown.tsx"

const tick = () => new Promise((resolve) => setTimeout(resolve))

/** A read that waits until `answer` is called. */
const lateRead = () => {
  const { promise, resolve } = Promise.withResolvers<string>()
  return { promise, answer: resolve }
}

test("a page waits for its first draw, then stays while a part of it loads", async () => {
  const first = lateRead()
  const second = lateRead()
  const next = lateRead()
  const [open, setOpen] = createSignal(false)
  const [other, setOther] = createSignal(false)
  const Part = (props: { read: Promise<string> }) => {
    const [data] = createResource(() => props.read)
    return <p>{data() ?? "…"}</p>
  }
  const Page = (props: { read: Promise<string> }) => {
    stayShown()
    return (
      <main>
        <Part read={props.read} />
        <input aria-label="Name" />
        <Show when={open()}>
          <Part read={second.promise} />
        </Show>
      </main>
    )
  }
  render(() => (
    <Suspense fallback={<p>loading</p>}>
      <Show when={other()} fallback={<Page read={first.promise} />}>
        <Page read={next.promise} />
      </Show>
    </Suspense>
  ))
  const text = () => document.body.textContent
  expect(text()).toBe("loading")
  first.answer("the page")
  await tick()
  expect(text()).toBe("the page")

  const field = document.querySelector("input")!
  field.focus()
  setOpen(true)
  await tick()
  expect(document.activeElement).toBe(field)
  expect(text()).toBe("the page…")
  second.answer("the part")
  await tick()
  expect(document.activeElement).toBe(field)
  expect(text()).toBe("the pagethe part")

  // The next page is drawn once its own reads are in, as the first was.
  setOpen(false)
  setOther(true)
  await tick()
  expect(text()).toBe("loading")
  next.answer("the next page")
  await tick()
  expect(text()).toBe("the next page")
})

test("a page that follows its skeleton in the same boundary stays too", async () => {
  const late = lateRead()
  const [ready, setReady] = createSignal(false)
  const [open, setOpen] = createSignal(false)
  const Late = () => {
    const [data] = createResource(() => late.promise)
    return <p>{data() ?? "…"}</p>
  }
  const Page = () => {
    stayShown()
    return (
      <main>
        the page
        <Show when={open()}>
          <Late />
        </Show>
      </main>
    )
  }
  render(() => (
    <Suspense fallback={<p>loading</p>}>
      <Show when={ready()} fallback={<p>skeleton</p>}>
        <Page />
      </Show>
    </Suspense>
  ))
  expect(document.body.textContent).toBe("skeleton")
  setReady(true)
  setOpen(true)
  await tick()
  expect(document.body.textContent).toBe("the page…")
})
