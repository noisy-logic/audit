/**
 * A component's slot that throws, while mounting or later from an effect of its own, fails its
 * place only: the page around it, and its error boundary, stay as they were. So does one that waits.
 */
import "../../../packages/web-core/test/dom.ts"
import { expect, test } from "bun:test"
import type { Slot } from "@audit/component-sdk/web"
import { createTestContext } from "@audit/component-sdk/testing/web"
import { solid } from "@audit/component-sdk/web/solid"
import { mountSlot, type SlotStatus } from "@audit/web-core/extensions/slots"
import {
  createEffect,
  createResource,
  createSignal,
  ErrorBoundary,
  getOwner,
  onCleanup,
  onMount,
  Suspense,
} from "solid-js"
import { render, settle } from "../../../packages/kit/test/dom.ts"
import { createSlotOwner } from "../src/components/component-slot.tsx"

// This file may not be the first to load the kit's test page, which empties it after each test.

/** A place on a page with an error boundary, as the app's routes have; its statuses as they come. */
const page = (slot: Slot<object>) => {
  const statuses: SlotStatus[] = []
  const Place = () => {
    const wrap = createSlotOwner(getOwner())
    const element = document.createElement("div")
    onMount(() => {
      const handle = mountSlot(
        slot,
        element,
        {},
        createTestContext().context,
        (status) => statuses.push(status),
        wrap,
      )
      onCleanup(handle.unmount)
    })
    return element
  }
  const { container } = render(() => (
    <ErrorBoundary fallback={<p>This page could not load</p>}>
      <Suspense fallback={<p>The page waits</p>}>
        <p>The page</p>
        <input aria-label="Typing here" />
        <Place />
      </Suspense>
    </ErrorBoundary>
  ))
  return { container, statuses }
}

test("a slot that throws while mounting fails its place, not the page", async () => {
  const { container, statuses } = page(() => {
    throw new Error("The probe exploded on purpose")
  })
  await settle()
  expect(container.textContent).toContain("The page")
  expect(container.textContent).not.toContain("could not load")
  expect(statuses.at(-1)).toEqual({ status: "failed", error: "The probe exploded on purpose" })
})

test("a slot whose effect throws later fails its place, not the page", async () => {
  const [broken, setBroken] = createSignal(false)
  const { container, statuses } = page((element) => {
    createEffect(() => {
      if (broken()) throw new Error("Broke later")
    })
    element.textContent = "The component"
    return { unmount: () => {} }
  })
  await settle()
  expect(statuses.at(-1)).toEqual({ status: "mounted" })
  setBroken(true)
  await settle()
  expect(container.textContent).toContain("The page")
  expect(container.textContent).not.toContain("could not load")
  expect(statuses.at(-1)).toEqual({ status: "failed", error: "Broke later" })
})

test("a slot that waits for its own data leaves the page on screen, and the focus where it is", async () => {
  let arrive = (_text: string) => {}
  const texts = new Promise<string>((resolve) => (arrive = resolve))
  const { container, statuses } = page(
    solid(() => {
      const [text] = createResource(() => texts)
      return <p>{text()}</p>
    }),
  )
  const input = container.querySelector("input")
  input?.focus()
  await settle()
  expect(container.textContent).not.toContain("The page waits")
  expect(document.activeElement).toBe(input)
  arrive("Loaded")
  await settle()
  expect(container.textContent).toContain("Loaded")
  expect(document.activeElement).toBe(input)
  expect(statuses.at(-1)).toEqual({ status: "mounted" })
})
