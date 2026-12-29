import { createTestContext } from "@audit/component-sdk/testing/web"
import "../../test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { QueryClient } from "@tanstack/query-core"

// Loaded after dom.ts registers the Lingui macro mock.
const { createWebContext } = await import("./context.ts")

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

const DOC_ID = "01a2ba93-2b53-72c9-9403-0e8af778b1cd"
const PROJECT_ID = "01a2ba93-2b53-72c9-9403-0e8af778b1ce"

const contextWith = (navigated: Array<string>) =>
  createWebContext(
    { id: "calendar" } as EnabledComponent,
    createTestContext().context.availability,
    {
      queryClient: new QueryClient(),
      locale: () => "en",
      timeZone: () => "UTC",
      user: () => ({ id: "u1", name: "Mia", role: "member" }),
      navigate: (path) => navigated.push(path),
      confirm: async () => true,
      pickItem: async () => null,
      overlay: async () => {},
      richText: createTestContext().context.richText,
    },
  )

/** Answers `POST /api/docs/daily` as the server does, recording what was asked. */
const serveDaily = (asked: Array<unknown>, status = 200) => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    expect(new URL(request.url).pathname).toBe("/api/docs/daily")
    const body = (await request.json()) as { readonly date: string }
    asked.push(body)
    if (status !== 200) return Response.json({ _tag: "Forbidden", message: "no" }, { status })
    return Response.json({
      id: DOC_ID,
      parentId: "018f0000-0000-7000-8000-000000000001",
      projectId: null,
      title: body.date,
      icon: null,
      position: "a0",
      restricted: false,
      reviewEveryDays: null,
      ownerUserId: null,
      verifiedAt: null,
      lastEditedAt: null,
      updatedAt: "2026-02-03T09:00:00.000Z",
      createdAt: "2026-02-03T09:00:00.000Z",
      createdBy: null,
      version: 1,
      dailyDate: body.date,
      personal: true,
      properties: {},
      aliases: [],
    })
  }) as typeof fetch
}

test("openDailyNote opens the day's note, the person's own or a project's", async () => {
  const navigated: Array<string> = []
  const asked: Array<unknown> = []
  serveDaily(asked)
  const context = contextWith(navigated)
  await context.openDailyNote("2026-02-03")
  await context.openDailyNote("2026-02-04", { projectId: PROJECT_ID })
  expect(asked).toEqual([{ date: "2026-02-03" }, { date: "2026-02-04", projectId: PROJECT_ID }])
  expect(navigated).toEqual([`/docs/${DOC_ID}`, `/docs/${DOC_ID}`])
})

test("openDailyNote rejects and goes nowhere when the server refuses", async () => {
  const navigated: Array<string> = []
  serveDaily([], 403)
  await expect(contextWith(navigated).openDailyNote("2026-02-03")).rejects.toBeDefined()
  expect(navigated).toEqual([])
})
