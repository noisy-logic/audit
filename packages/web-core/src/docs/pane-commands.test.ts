import "../../test/dom.ts"
import { expect, test } from "bun:test"
import type { DocId } from "@audit/domain/ids"
import { listenPaneCommands, requestPaneCommand, type PaneCommand } from "./pane-commands.ts"

/** A doc's pane that takes commands only once `load` is called, as while its editor loads. */
const loadingPane = (id: string) => {
  const docId = id as DocId
  const seen: PaneCommand[] = []
  let ready = false
  const stop = listenPaneCommands(docId, (command) => {
    if (!ready) return false
    seen.push(command)
    return true
  })
  return { docId, seen, load: () => (ready = true), stop }
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const settle = () => new Promise((resolve) => setTimeout(resolve, 100))

test("a requested command waits until the doc's pane can take it", async () => {
  const pane = loadingPane("doc-1")
  requestPaneCommand(pane.docId, "focus")
  await nextFrame()
  await nextFrame()
  expect(pane.seen).toEqual([])
  pane.load()
  await settle()
  expect(pane.seen).toEqual(["focus"])
  pane.stop()
})

test("a person who moved on meanwhile keeps the focus where they went", async () => {
  for (const event of [
    new MouseEvent("pointerdown", { bubbles: true }),
    new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
    new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
  ]) {
    const pane = loadingPane("doc-2")
    requestPaneCommand(pane.docId, "focus")
    document.body.dispatchEvent(event)
    pane.load()
    await settle()
    expect(pane.seen).toEqual([])
    pane.stop()
  }
})

test("letters typed while the note loads are meant for it: focus still comes", async () => {
  const pane = loadingPane("doc-3")
  requestPaneCommand(pane.docId, "focus")
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }))
  pane.load()
  await settle()
  expect(pane.seen).toEqual(["focus"])
  pane.stop()
})
