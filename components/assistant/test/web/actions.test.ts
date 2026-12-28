import "../../../../packages/web-core/test/dom.ts"
import { describe, expect, test } from "bun:test"
import { createTestContext, runAction, testTextField } from "@audit/component-sdk/testing/web"
import type { ComponentAction } from "@audit/component-sdk/web"
import web from "../../src/web.tsx"

const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Bun.sleep(0)
}

const on = {
  available: true,
  reason: null,
  features: {
    assistant: true,
    semantic_search: true,
    summaries: true,
    doc_upkeep: true,
    editor: true,
    chat: true,
    board: true,
  },
  generativeUi: false,
  generativeUiWorkspace: false,
}

/** The `POST /actions` bodies, answered by `answer`. */
const recording = (answer: (body: unknown) => unknown) => {
  const sent: Array<unknown> = []
  return {
    sent,
    routes: (request: {
      readonly method: string
      readonly path: string
      readonly body: unknown
    }) => {
      if (request.method !== "POST" || request.path !== "/actions") return undefined
      sent.push(request.body)
      return answer(request.body)
    },
  }
}

describe("text actions", () => {
  test("translate asks nothing until the offer is shown, then in the language picked", async () => {
    const field = testTextField("Hola a todos. Nos vemos el lunes.", {
      selected: "Nos vemos el lunes.",
    })
    const calls = recording(() => ({ text: "See you on Monday.", proposals: [] }))
    await runAction(
      web,
      "translate",
      { place: "selection", item: { kind: "doc", id: "doc-1", title: "Plan" }, field },
      { routes: calls.routes, locale: "es", availability: on },
    )
    expect(field.changes).toEqual([])
    const [offer] = field.offers
    if (offer === undefined) throw new Error("no offer was shown")
    expect(calls.sent).toEqual([])
    expect(offer.choice?.value).toBe("es")
    expect(offer.replaces).toBe(true)
    expect(await offer.result(new AbortController().signal, "en")).toBe("See you on Monday.")
    expect(calls.sent).toEqual([
      {
        surface: "editor",
        action: "translate",
        selection: "Nos vemos el lunes.",
        docId: "doc-1",
        targetLocale: "en",
      },
    ])
  })

  test("a summary goes beside the text, and a refusal says what to do", async () => {
    const field = testTextField("A long text.", { in: "task" })
    await runAction(
      web,
      "summarize",
      { place: "text", item: { kind: "task", id: "task-1", title: "Ship" }, field },
      {
        availability: on,
        routes: (request) =>
          request.path === "/actions"
            ? new Response(
                JSON.stringify({
                  error: { code: "budget", message: "The monthly AI budget is used up" },
                }),
                { status: 409 },
              )
            : undefined,
      },
    )
    const [offer] = field.offers
    expect(offer?.replaces).toBe(false)
    await expect(offer?.result(new AbortController().signal, null)).rejects.toThrow(
      "This month's AI budget is used up. It starts again on the 1st; an admin can raise it.",
    )
  })

  test("an empty field offers nothing and asks nothing", async () => {
    const field = testTextField("  ")
    const calls = recording(() => ({ text: "x", proposals: [] }))
    const run = await runAction(
      web,
      "rewrite",
      { place: "text", field },
      { routes: calls.routes, availability: on },
    )
    expect(field.offers).toEqual([])
    expect(calls.sent).toEqual([])
    expect(run.toasts.map((toast) => toast.title)).toEqual([
      "There is no text to work on yet. Write or select some first.",
    ])
  })
})

describe("a drafted reply", () => {
  test("goes into the empty message field of a thread, and nothing is sent", async () => {
    const field = testTextField("", { in: "message" })
    const calls = recording(() => ({ text: "Sounds good, see you then.", proposals: [] }))
    await runAction(
      web,
      "draft_reply",
      {
        place: "composer",
        item: {
          kind: "thread",
          id: "root-1",
          title: "Release",
          parent: { kind: "channel", id: "channel-1", title: "general" },
        },
        field,
      },
      { routes: calls.routes, availability: on },
    )
    await settle()
    expect(calls.sent).toEqual([
      { surface: "chat", action: "draft_reply", channelId: "channel-1", threadRootId: "root-1" },
    ])
    expect(field.current()).toBe("Sounds good, see you then.")
  })
})

describe("calendar questions", () => {
  const event = { kind: "calendar:event", id: "event-1", title: "Hiring sync" }
  const today = new Date().toISOString().slice(0, 10)
  const at = (day: string, time: string) => `${day}T${time}:00.000Z`
  const dayAfter = (days: number) =>
    new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10)

  test("read as the person would ask them, the event and its dates going along as context", async () => {
    const period = { from: at(today, "15:00"), to: at(today, "16:00") }
    const run = await runAction(
      web,
      "meeting_prep",
      { place: "event", item: event, period },
      { availability: on, timeZone: "UTC" },
    )
    expect(run.panelsOpened).toEqual([
      {
        id: "chat",
        data: {
          ask: "Prepare me for Hiring sync, today at 3:00 PM",
          context: [
            event,
            { kind: "period", id: `${period.from}/${period.to}`, title: "today at 3:00 PM" },
          ],
        },
      },
    ])
  })

  test("whole days read as days: an all-day event, a week shown", async () => {
    const allDay = await runAction(
      web,
      "agenda",
      {
        place: "event",
        item: event,
        period: { from: at(dayAfter(1), "00:00"), to: at(dayAfter(2), "00:00") },
      },
      { availability: on, timeZone: "UTC" },
    )
    expect(allDay.panelsOpened.map((opened) => opened.data)).toMatchObject([
      { ask: "Suggest an agenda for Hiring sync, tomorrow" },
    ])
    const week = await runAction(
      web,
      "summarize_week",
      {
        place: "calendar",
        period: { from: "2027-03-01T00:00:00.000Z", to: "2027-03-08T00:00:00.000Z" },
      },
      { availability: on, timeZone: "UTC" },
    )
    expect(week.panelsOpened.map((opened) => opened.data)).toEqual([
      {
        ask: "Summarize my calendar for Mar 1 – 7",
        context: [
          {
            kind: "period",
            id: "2027-03-01T00:00:00.000Z/2027-03-08T00:00:00.000Z",
            title: "Mar 1 – 7",
          },
        ],
      },
    ])
  })
})

describe("when it is offered", () => {
  const shown = (id: string, context: ReturnType<typeof createTestContext>["context"]) => {
    const action: ComponentAction | undefined = web.actions?.[id]
    if (action === undefined || typeof action === "function" || action.shown === undefined)
      throw new Error(`${id} has no switch`)
    return action.shown(context)
  }

  test("each action follows its feature's switch and the person's AI, live", () => {
    const test = createTestContext({ availability: on })
    const rewrite = shown("rewrite", test.context)
    const triage = shown("triage", test.context)
    expect([rewrite.get(), triage.get()]).toEqual([true, true])
    test.setAvailability({ ...on, features: { ...on.features, editor: false } })
    expect([rewrite.get(), triage.get()]).toEqual([false, true])
    test.setAvailability({ ...on, available: false, reason: "no_provider", features: {} })
    expect([rewrite.get(), triage.get()]).toEqual([false, false])
  })
})
