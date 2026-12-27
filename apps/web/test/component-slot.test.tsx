/**
 * A component's slot that throws, while mounting or later from an effect of its own, fails its
 * place only: the page around it, and its error boundary, stay as they were.
 */
import "../../../packages/web-core/test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import type { Slot } from "@audit/component-sdk/web"
import { createTestContext } from "@audit/component-sdk/testing/web"
import { mountSlot, type SlotStatus } from "@audit/web-core/extensions/slots"
import { createEffect, createSignal, ErrorBoundary, getOwner, onCleanup, onMount } from "solid-js"
import { cleanup, render, settle } from "../../../packages/kit/test/dom.ts"
import { createSlotOwner } from "../src/components/component-slot.tsx"

// This file may not be the first to load the kit's test page, which empties it after each test.
afterEach(cleanup)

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
      <p>The page</p>
      <Place />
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
