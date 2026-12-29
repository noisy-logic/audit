import "../../../../packages/web-core/test/dom.ts"
import { expect, test } from "bun:test"
import { failureOf } from "../../src/web/api.ts"
import { gistOf, turnsOf } from "../../src/web/store.ts"

test("a screen reader hears the answer's first sentence, not its Markdown or blocks", () => {
  expect(
    gistOf(
      "```audit-ui\nroot = Stack([])\n```\n\n**Most** open work sits in [Review](/p/x). Then more.",
    ),
  ).toBe("Most open work sits in Review.")
  expect(gistOf("```audit-ui\nroot = Stack([])\n```")).toBe("")
  const long = gistOf("word ".repeat(80))
  expect(long.length).toBeLessThanOrEqual(150)
  expect(long.endsWith("…")).toBe(true)
})

test("Looked at names what the answer read, never the proposals it made", () => {
  const at = new Date()
  const [turn] = turnsOf([
    { id: "q", role: "user", parts: [{ type: "text", text: "Plan it" }], createdAt: at },
    {
      id: "a",
      role: "assistant",
      parts: [
        { type: "tool-call", callId: "1", name: "search_workspace", input: {} },
        { type: "tool-call", callId: "2", name: "propose_doc_edit", input: {} },
      ],
      createdAt: at,
    },
    {
      id: "t",
      role: "tool",
      parts: [
        { type: "tool-result", callId: "1", name: "search_workspace", output: [] },
        {
          type: "tool-result",
          callId: "2",
          name: "propose_doc_edit",
          output: { proposalId: "p", status: "pending", summary: "Edit" },
        },
      ],
      createdAt: at,
    },
  ])
  expect(turn?.answer?.tools).toEqual(["search_workspace"])
})

test("a provider the server cannot reach reads as that, not as a refusal", () => {
  expect(
    failureOf(
      new Error(
        "The assistant cannot reach its provider: http://10.0.0.5:11434/v1/chat/completions is not https",
      ),
    ).kind,
  ).toBe("unreachable")
  expect(failureOf(new Error("The provider refused the call: HttpError, HTTP 401")).kind).toBe(
    "provider",
  )
})
