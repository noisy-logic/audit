import "../../test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { createDraftSaver } from "./composer.ts"
import { hasDraft, readDraft, writeDraft } from "./drafts.ts"

const typed: RichDoc = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Half a sentence" }] }],
}

afterEach(() => writeDraft("task:t1:description", null))

test("a draft still waiting for the pause is kept when the page goes", () => {
  const saver = createDraftSaver("task:t1:description")
  saver.save(typed)
  expect(hasDraft("task:t1:description")).toBe(false)
  window.dispatchEvent(new Event("pagehide"))
  expect(readDraft("task:t1:description")).toEqual(typed)
})

test("sent, the draft is forgotten and the page going writes nothing back", () => {
  const saver = createDraftSaver("task:t1:description")
  saver.save(typed)
  saver.sent()
  window.dispatchEvent(new Event("pagehide"))
  expect(hasDraft("task:t1:description")).toBe(false)
})
