import "./dom.ts"
import { expect, test } from "bun:test"
import { mountSlot } from "@audit/component-sdk/testing/web"
import web from "../../src/web.tsx"

/** Lets the fake server's answers (promises, no timers) reach the page. */
const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
}

test("the page shows the greeting from the server and asks again", async () => {
  let visits = 0
  const page = await mountSlot(
    web.pages!["/"]!,
    { page: "/", params: {}, search: new URLSearchParams(), setTitle: () => {} },
    { routes: () => ({ text: "Hello, Mia!", visits: ++visits }) },
  )
  await settle()
  expect(page.element.textContent).toContain("Hello, Mia!")
  expect(page.element.textContent).toContain("Visits: 1")
  page.element.querySelector("button")!.click()
  await settle()
  expect(page.element.textContent).toContain("Visits: 2")
  page.unmount()
  // Its own element, not the whole page: other tests share the document.
  expect(document.body.contains(page.element)).toBe(false)
})

test("the block shows its text and makes it louder, in the person's language", async () => {
  const changes: Array<string> = []
  const block = await mountSlot(
    web.docBlocks!.greeting!,
    { source: "Hi\n", editable: true, onChange: (source: string) => void changes.push(source) },
    { locale: "pt-BR" },
  )
  expect(block.element.textContent).toContain("Hi")
  const louder = block.element.querySelector("button")!
  expect(louder.textContent).toBe("Mais alto")
  louder.click()
  expect(changes).toEqual(["Hi!"])
  block.update({ source: "Hi!", editable: false, onChange: () => {} })
  expect(block.element.querySelector("button")).toBeNull()
  block.unmount()
})
