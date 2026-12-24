import "../../../apps/web/test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react"
// Uses Lingui macros: loaded after dom.ts registers their mock.
const { Sidebar, SidebarProvider } = await import("../src/sidebar.tsx")

afterEach(cleanup)

const panel = () => document.querySelector<HTMLElement>("[data-sidebar]")!
const peeking = () => panel().hasAttribute("data-peek")

const move = (movementX: number) => {
  const event = new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" })
  Object.defineProperties(event, { movementX: { value: movementX }, movementY: { value: 0 } })
  fireEvent(panel(), event)
}

test("a collapsed rail peeks open for a moving mouse, not for one it appeared under", async () => {
  render(
    <SidebarProvider defaultOpen={false}>
      <Sidebar aria-label="Navigation">Home</Sidebar>
    </SidebarProvider>,
  )
  // The page loaded, or the sidebar collapsed, under a resting mouse: browsers report it entering
  // and even moving, by no distance.
  fireEvent.pointerEnter(panel(), { pointerType: "mouse" })
  move(0)
  await Bun.sleep(300)
  expect(peeking()).toBe(false)

  move(4)
  await waitFor(() => expect(peeking()).toBe(true))
  fireEvent.pointerLeave(panel(), { pointerType: "mouse" })
  await waitFor(() => expect(peeking()).toBe(false))
})
