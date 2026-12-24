import "../../../test/dom.ts"
import { expect, test } from "bun:test"
import { renderHook } from "@testing-library/react"
import type { DocId } from "@audit/domain/ids"
import { requestPaneCommand, usePaneCommands, type PaneCommand } from "./pane-commands.ts"

test("a requested command waits until the doc's pane can take it", async () => {
  const docId = "doc-1" as DocId
  const seen: PaneCommand[] = []
  let ready = false
  const handler = (command: PaneCommand) => {
    if (!ready) return false
    seen.push(command)
    return true
  }
  const view = renderHook(() => usePaneCommands(docId, handler))
  requestPaneCommand(docId, "focus")
  await new Promise((resolve) => requestAnimationFrame(resolve))
  await new Promise((resolve) => requestAnimationFrame(resolve))
  expect(seen).toEqual([])
  ready = true
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(seen).toEqual(["focus"])
  view.unmount()
})
