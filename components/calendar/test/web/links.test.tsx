import "../../../../packages/web-core/test/dom.ts"
import { expect, test } from "bun:test"
import { mountSlot } from "@audit/component-sdk/testing/web"
import type { PageProps } from "@audit/component-sdk/web"
import web from "../../src/web.tsx"

/** Lets the fake server's answers (promises, no timers) reach the page. */
const settle = async () => {
  for (let turn = 0; turn < 40; turn++) await Bun.sleep(0)
}

const EVENT = "11111111-1111-4111-8111-111111111111"
const DOC = "22222222-2222-4222-8222-222222222222"
const TASK = "33333333-3333-4333-8333-333333333333"

const event = {
  eventId: EVENT,
  calendarId: "cal-1",
  title: "Weekly sync",
  occurrenceStart: "2026-02-03T10:00:00.000Z",
  startsAt: "2026-02-03T10:00:00.000Z",
  endsAt: "2026-02-03T11:00:00.000Z",
  allDay: false,
  timezone: "UTC",
  rrule: null,
  isOverride: false,
  location: "",
  description: null,
  attendees: [],
  reminders: [],
  version: 1,
  createdBy: "user-1",
  links: [{ kind: "doc", id: DOC, title: "Apollo spec" }],
}

const mountEvent = (edit: boolean) => {
  const writes: Array<{ path: string; body: unknown }> = []
  // What the server holds: a link made or removed is in the next read of the event.
  let links: ReadonlyArray<{ kind: string; id: string; title: string }> = event.links
  const shown = mountSlot(
    web.pages!["/event/:id"]!,
    {
      page: "/event/:id",
      params: { id: EVENT },
      search: new URLSearchParams(),
      setTitle: () => {},
    } satisfies PageProps,
    {
      componentId: "calendar",
      pick: (asked) =>
        asked.types.includes("task")
          ? {
              id: TASK,
              type: "task",
              title: "Prepare the budget review",
              href: "/p/engineering/t/7",
              restricted: false,
              deleted: false,
            }
          : null,
      routes: ({ method, path, body }) => {
        if (method === "GET" && path === "/calendars")
          return [
            {
              id: "cal-1",
              projectId: null,
              ownerUserId: "user-1",
              teamId: null,
              name: "Mine",
              color: "#4f46e5",
              version: 1,
              access: { edit, manage: edit },
              projectSlug: null,
            },
          ]
        if (method === "GET" && path === `/events/${EVENT}`) return { ...event, links }
        if (method === "POST" && path.startsWith(`/events/${EVENT}/links`)) {
          writes.push({ path, body })
          const { kind, targetId } = body as { kind: string; targetId: string }
          links = path.endsWith("/unlink")
            ? links.filter((link) => link.id !== targetId)
            : [...links, { kind, id: targetId, title: "Prepare the budget review" }]
          return new Response(null, { status: 204 })
        }
        return undefined
      },
    },
  )
  return { shown, writes }
}

const buttonNamed = (element: HTMLElement, name: string) =>
  [...element.querySelectorAll("button")].find(
    (button) => (button.getAttribute("aria-label") ?? button.textContent?.trim()) === name,
  )

test("an event's details link what the app's picker gives, open its items and remove them", async () => {
  const { shown: mounting, writes } = mountEvent(true)
  const shown = await mounting
  await settle()
  const doc = [...shown.element.querySelectorAll("a")].find((a) => a.textContent === "Apollo spec")
  expect(doc?.getAttribute("href")).toBe(`/docs/${DOC}`)
  doc!.click()
  expect(shown.visited).toEqual([`/docs/${DOC}`])

  buttonNamed(shown.element, "Link a task or doc")!.click()
  await settle()
  // What is linked already is not offered again.
  expect(shown.picks).toEqual([
    { types: ["task", "doc"], title: "Link a task or doc", linked: [DOC] },
  ])
  expect(writes).toEqual([
    { path: `/events/${EVENT}/links`, body: { kind: "task", targetId: TASK } },
  ])
  const task = [...shown.element.querySelectorAll("a")].find(
    (a) => a.textContent === "Prepare the budget review",
  )
  expect(task?.getAttribute("href")).toBe(`/t/${TASK}`)

  buttonNamed(shown.element, "Remove Apollo spec")!.click()
  await settle()
  expect(writes.at(-1)).toEqual({
    path: `/events/${EVENT}/links/unlink`,
    body: { kind: "doc", targetId: DOC },
  })
  expect(shown.element.textContent).not.toContain("Apollo spec")
  shown.unmount()
})

test("someone who may not change the event reads its links, with nothing to link or remove", async () => {
  const { shown: mounting } = mountEvent(false)
  const shown = await mounting
  await settle()
  expect(shown.element.textContent).toContain("Apollo spec")
  expect(buttonNamed(shown.element, "Link a task or doc")).toBeUndefined()
  expect(buttonNamed(shown.element, "Remove Apollo spec")).toBeUndefined()
  shown.unmount()
})
